// Cliente en línea: conexión WebSocket, lobby, salas y partida sincronizada.
import { $, esc } from './utils.js';
import { PLAYER_COLORS, DUEL_MODES, maxDiceFor } from './config.js';
import { sfx } from './audio.js';

export class OnlineClient {
  /**
   * hooks: {
   *   presenter, ui,
   *   buildBoard(layout) -> board,
   *   showScreen(name),       // 'home' | 'lobby' | 'room' | 'game'
   *   currentScreen() -> name,
   *   enterGame(board),
   * }
   */
  constructor(hooks) {
    this.h = hooks;
    this.ws = null;
    this.myId = null;
    this.connected = false;
    this.room = null;
    this.players = null;
    this.actor = null;
    this.sentAct = false;
    this.retry = 0;
    this.pendingJoin = new URLSearchParams(location.search).get('sala')?.toUpperCase() || null;
    // la versión de un solo archivo (jugar.html) no tiene servidor
    this.available = !window.__STANDALONE && (location.protocol === 'http:' || location.protocol === 'https:');
    this.name = (() => { try { return localStorage.getItem('sye3d-name') || ''; } catch { return ''; } })();
    // identidad de esta pestaña: sobrevive recargas y caídas de red, así puedes volver a tu partida
    this.pid = (() => { try { return sessionStorage.getItem('sye3d-pid') || ''; } catch { return ''; } })();
    this.lastRoom = null;        // { code, status } para volver a entrar tras una desconexión
    this.inGame = false;
    this.retryTimer = null;
    this.bindDom();
    if (this.available) this.connect();
    else this.setStatus('offline');

    // al volver a la pestaña: reconectar de inmediato y retomar el control si estabas en automático
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !this.available) return;
      if (!this.connected && !this.ws) { clearTimeout(this.retryTimer); this.retry = 0; this.connect(); }
    });
    const wake = () => { if (this.inGame && this.amAway) this.resume(); };
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    $('#auto-banner').addEventListener('click', () => this.resume());
  }

  get mySeat() { return this.players ? this.players.findIndex(p => p.id === this.myId) : -1; }
  get amAway() { const i = this.mySeat; return i >= 0 && !!this.h.presenter.players[i]?.away; }

  resume() { this.send({ t: 'resume' }); }

  setBanner(id, show, html) {
    const el = $(id);
    if (html != null) el.innerHTML = html;
    el.classList.toggle('hidden', !show);
  }

  /* ---------------- conexión ---------------- */
  connect() {
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    let ws;
    try { ws = new WebSocket(url); } catch { return this.scheduleRetry(); }
    this.ws = ws;
    this.setStatus('connecting');
    ws.onopen = () => {
      this.connected = true;
      this.retry = 0;
      this.setStatus('online');
      this.send({ t: 'hello', name: this.name || 'Invitado', pid: this.pid || undefined });
    };
    ws.onmessage = e => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.handle(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.ws = null;
      this.setStatus('offline');
      if (this.room) this.lastRoom = { code: this.room.code, status: this.room.status };
      this.room = null;
      if (this.inGame) {
        // nos quedamos en la pantalla de juego: al reconectar el servidor nos regresa a la partida
        this.setBanner('#net-banner', true, '🔌 Conexión perdida · reconectando… <small>La CPU juega por ti mientras tanto</small>');
      } else if (this.h.currentScreen() === 'room') {
        this.h.ui.toast('🔌 Conexión perdida', 'Reconectando…');
      }
      this.scheduleRetry();
    };
  }

  scheduleRetry() {
    this.retry = Math.min(this.retry + 1, 5);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), this.retry === 1 ? 400 : 1000 * this.retry);
  }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  setStatus(s) {
    const badge = $('#online-badge');
    const map = {
      offline: this.available ? '● sin conexión' : '● requiere servidor',
      connecting: '● conectando…',
      online: badge.dataset.count ? `● ${badge.dataset.count} en línea` : '● en línea',
    };
    badge.textContent = map[s];
    badge.className = `badge ${s}`;
    $('#btn-online').disabled = !this.available;
    document.querySelectorAll('.lobby-online').forEach(el => {
      el.textContent = s === 'online' ? el.textContent : map[s];
    });
  }

  /* ---------------- mensajes del servidor ---------------- */
  handle(msg) {
    switch (msg.t) {
      case 'welcome': {
        this.myId = msg.id;
        this.pid = msg.pid;
        try { sessionStorage.setItem('sye3d-pid', msg.pid); } catch { /* sin almacenamiento */ }
        this.setBanner('#net-banner', false);
        if (msg.resumed) break;   // el servidor nos manda de vuelta a la partida ('start' con resume)
        const last = this.lastRoom;
        this.lastRoom = null;
        if (this.pendingJoin && this.name) {
          this.joinPending();
        } else if (last && (this.inGame || last.status === 'waiting')) {
          // estábamos en una sala o partida: intentar volver con el código
          this.send({ t: 'joinRoom', code: last.code });
          if (this.inGame) this.rejoinTimer = setTimeout(() => this.lostGame(), 2500);
        } else if (this.inGame) {
          this.lostGame();
        }
        break;
      }
      case 'online': {
        const badge = $('#online-badge');
        badge.dataset.count = msg.count;
        badge.textContent = `● ${msg.count} en línea`;
        badge.className = 'badge online';
        const txt = `● ${msg.count} en línea · ${msg.playing} jugando · ${msg.rooms} sala${msg.rooms === 1 ? '' : 's'}`;
        document.querySelectorAll('.lobby-online').forEach(el => { el.textContent = txt; });
        break;
      }
      case 'lobby':
        this.renderRooms(msg.rooms);
        break;
      case 'room': {
        const prev = this.room;
        this.room = msg;
        this.renderRoom();
        const screen = this.h.currentScreen();
        if (msg.status === 'waiting' && (screen === 'lobby' || screen === 'game' || screen === 'home' || !prev)) {
          this.inGame = false;
          $('#win').classList.add('hidden');
          this.h.showScreen('room');
        }
        if (msg.status === 'finished') this.updateWinButtons();
        break;
      }
      case 'error':
        if (this.inGame && this.rejoinTimer) { clearTimeout(this.rejoinTimer); this.rejoinTimer = null; this.lostGame(); }
        this.flash(msg.msg);
        break;
      case 'start': {
        clearTimeout(this.rejoinTimer);
        this.rejoinTimer = null;
        const board = this.h.buildBoard(msg.layout);
        this.players = msg.players;
        this.actor = msg.resume ? msg.resume.actor : null;
        this.sentAct = false;
        this.inGame = true;
        this.h.presenter.begin(board, msg.players, msg.options,
          i => !!this.players && this.players[i].id === this.myId);
        if (msg.resume) this.h.presenter.restore(msg.resume);
        this.h.enterGame(board, !!msg.resume);
        if (msg.resume) this.h.ui.toast('🔄 ¡De vuelta en la partida!');
        this.setBanner('#auto-banner', false);
        break;
      }
      case 'presence': {
        if (!this.players) return;
        this.h.presenter.setPresence(msg.p, msg.away, msg.reason);
        if (msg.p === this.mySeat) {
          this.setBanner('#auto-banner', msg.away,
            '🤖 Estabas inactivo: la CPU está jugando por ti. <b>Toca aquí para retomar</b>');
        }
        break;
      }
      case 'react':
        if (this.players) this.h.onReact?.(msg.p, msg.text);
        break;
      case 'events': {
        if (!this.players) return;
        this.actor = msg.actor;
        this.sentAct = false;
        const seq = msg.seq;
        if (msg.events.some(e => e.t === 'win')) this.inGame = false;
        this.h.presenter.play(msg.events).then(() => this.send({ t: 'ack', seq }));
        break;
      }
    }
  }

  /** Ya no se pudo volver a la partida (terminó o se cerró la sala). */
  lostGame() {
    this.inGame = false;
    this.players = null;
    this.setBanner('#net-banner', false);
    this.setBanner('#auto-banner', false);
    this.h.presenter.clear();
    this.h.showScreen('lobby');
    this.flash('La partida en la que estabas ya terminó o se cerró.');
  }

  /** El usuario quiere tirar (botón, duelo o Espacio). */
  requestAct() {
    if (!this.players || this.sentAct || this.h.presenter.busy) return;
    if (this.amAway) this.resume();
    const p = this.players[this.actor];
    if (!p || p.id !== this.myId) return;
    this.sentAct = true;
    this.send({ t: 'act' });
  }

  /** Manda una reacción a la sala (el servidor la reenvía a todos, incluido uno mismo). */
  sendReact(text) {
    if (!this.players || this.mySeat < 0) return false;
    this.send({ t: 'react', text });
    return true;
  }

  isHost() { return this.room && this.room.hostId === this.myId; }

  leaveRoom() {
    this.send({ t: 'leaveRoom' });
    this.room = null;
    this.lastRoom = null;
    this.players = null;
    this.inGame = false;
    this.setBanner('#auto-banner', false);
    this.setBanner('#net-banner', false);
    this.h.presenter.clear();
    this.h.showScreen('lobby');
  }

  backToRoom() { this.send({ t: 'backToRoom' }); }

  updateWinButtons() {
    const again = $('#btn-again');
    if (this.isHost()) {
      again.disabled = false;
      again.textContent = 'Volver a la sala';
    } else {
      again.disabled = true;
      again.textContent = 'Esperando al anfitrión…';
    }
    $('#btn-tomenu').textContent = 'Salir al lobby';
  }

  /* ---------------- lobby ---------------- */
  saveName() {
    const n = $('#lobby-name').value.trim().slice(0, 14);
    if (!n) {
      this.flash('Escribe tu nombre para jugar.');
      $('#lobby-name').focus();
      return false;
    }
    this.name = n;
    try { localStorage.setItem('sye3d-name', n); } catch { /* sin almacenamiento */ }
    this.send({ t: 'hello', name: n });
    return true;
  }

  joinPending() {
    const code = this.pendingJoin;
    this.pendingJoin = null;
    history.replaceState(null, '', location.pathname);
    this.send({ t: 'joinRoom', code });
  }

  flash(text) {
    const el = this.h.currentScreen() === 'room' ? $('#room-msg') : $('#lobby-msg');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => el.classList.remove('show'), 3500);
  }

  renderRooms(rooms) {
    const list = $('#room-list');
    const open = rooms.filter(r => r.status === 'waiting');
    const busy = rooms.filter(r => r.status !== 'waiting');
    if (!rooms.length) {
      list.innerHTML = '<div class="empty">No hay salas abiertas. ¡Crea una e invita a tus amigos!</div>';
      return;
    }
    list.innerHTML = [...open, ...busy].map(r => `
      <button class="room-item" data-code="${esc(r.code)}" ${r.status !== 'waiting' || r.players >= r.max ? 'disabled' : ''}>
        <span class="code">${esc(r.code)}</span>
        <span class="host">Sala de ${esc(r.host)}<small>Tablero ${r.size}</small></span>
        <span class="count">${r.players}/${r.max}</span>
        <span class="state ${r.status}">${r.status === 'waiting' ? 'Unirse' : 'Jugando'}</span>
      </button>`).join('');
  }

  /* ---------------- sala ---------------- */
  renderRoom() {
    const r = this.room;
    if (!r) return;
    const host = this.isHost();
    const st = r.settings;
    $('#room-code').textContent = r.code;
    const total = r.members.length + st.cpus;
    $('#room-count').textContent = `${total}/${r.max} jugadores`;

    const rows = r.members.map(m => `
      <div class="member">
        <span class="dot" style="background:${PLAYER_COLORS[m.color].css}"></span>
        <span class="n">${esc(m.name)}${m.id === this.myId ? ' <small>(tú)</small>' : ''}</span>
        ${m.id === r.hostId ? '<span class="tag">👑 Anfitrión</span>' : ''}
      </div>`);
    for (let i = 0; i < st.cpus; i++) {
      rows.push(`
      <div class="member cpu">
        <span class="dot" style="background:${PLAYER_COLORS[r.members.length + i].css}"></span>
        <span class="n">CPU ${i + 1}</span><span class="tag">🤖</span>
      </div>`);
    }
    $('#room-members').innerHTML = rows.join('');

    // ajustes
    document.querySelectorAll('#r-size button').forEach(b => {
      b.classList.toggle('active', +b.dataset.t === st.size);
      b.disabled = !host;
    });
    const maxD = maxDiceFor(st.size);
    $('#r-dice-block').classList.toggle('hidden', maxD <= 1);
    document.querySelectorAll('#r-dice button').forEach(b => {
      b.classList.toggle('off', +b.dataset.d > maxD);
      b.classList.toggle('active', +b.dataset.d === st.dice);
      b.disabled = !host;
    });
    $('#r-cpus').textContent = st.cpus;
    $('#r-cpu-minus').disabled = !host || st.cpus <= 0;
    $('#r-cpu-plus').disabled = !host || total >= r.max;
    $('#r-bounce').checked = st.bounce;
    $('#r-six').checked = st.sixExtra;
    $('#r-duel').checked = st.duels;
    $('#r-duel-mode').value = st.duelMode;
    ['#r-bounce', '#r-six', '#r-duel', '#r-duel-mode'].forEach(s => { $(s).disabled = !host; });
    $('#r-duel-mode').disabled = !host || !st.duels;
    $('#r-duel-desc').textContent = !st.duels ? '' : st.duelMode === 'random'
      ? 'En cada duelo gira una ruleta: 🏠 regreso a casa, ↕️ avance y retroceso o ❄️ congelado.'
      : DUEL_MODES[st.duelMode].desc;

    $('#btn-room-start').classList.toggle('hidden', !host);
    $('#btn-room-start').disabled = total < 2;
    $('#room-wait').classList.toggle('hidden', host);
    $('#room-wait').textContent = r.status === 'playing'
      ? 'La partida está en curso…'
      : `Esperando a que ${esc(r.members.find(m => m.id === r.hostId)?.name || 'el anfitrión')} inicie la partida…`;
    $('#room-settings').classList.toggle('readonly', !host);
  }

  sendSettings(partial) {
    if (!this.isHost()) return;
    this.send({ t: 'settings', settings: partial });
  }

  bindDom() {
    $('#lobby-name').value = this.name;
    $('#lobby-name').addEventListener('keydown', e => { if (e.key === 'Enter') this.saveName(); });
    $('#lobby-name').addEventListener('change', () => { if ($('#lobby-name').value.trim()) this.saveName(); });
    $('#btn-create').addEventListener('click', () => {
      sfx.unlock();
      if (!this.connected) return this.flash('Sin conexión con el servidor.');
      if (this.saveName()) this.send({ t: 'createRoom' });
    });
    const join = code => {
      sfx.unlock();
      if (!this.connected) return this.flash('Sin conexión con el servidor.');
      if (!code) return this.flash('Escribe el código de la sala.');
      if (this.saveName()) this.send({ t: 'joinRoom', code });
    };
    $('#btn-join').addEventListener('click', () => join($('#join-code').value.trim().toUpperCase()));
    $('#join-code').addEventListener('keydown', e => { if (e.key === 'Enter') join($('#join-code').value.trim().toUpperCase()); });
    $('#room-list').addEventListener('click', e => {
      const item = e.target.closest('.room-item');
      if (item && !item.disabled) join(item.dataset.code);
    });

    $('#btn-room-leave').addEventListener('click', () => this.leaveRoom());
    $('#btn-room-start').addEventListener('click', () => { sfx.unlock(); this.send({ t: 'start' }); });
    $('#btn-room-copy').addEventListener('click', async () => {
      const link = `${location.origin}${location.pathname}?sala=${this.room?.code}`;
      try {
        if (navigator.share && matchMedia('(pointer: coarse)').matches) {
          await navigator.share({ title: 'Serpientes y Escaleras 3D', text: `¡Únete a mi sala ${this.room?.code}!`, url: link });
        } else {
          await navigator.clipboard.writeText(link);
          this.flash('🔗 Enlace copiado: compártelo con tus amigos.');
        }
      } catch {
        this.flash(`Comparte este enlace: ${link}`);
      }
    });

    $('#r-size').addEventListener('click', e => { const t = e.target.dataset.t; if (t) this.sendSettings({ size: +t }); });
    $('#r-dice').addEventListener('click', e => { const d = e.target.dataset.d; if (d) this.sendSettings({ dice: +d }); });
    $('#r-cpu-minus').addEventListener('click', () => this.sendSettings({ cpus: this.room.settings.cpus - 1 }));
    $('#r-cpu-plus').addEventListener('click', () => this.sendSettings({ cpus: this.room.settings.cpus + 1 }));
    $('#r-bounce').addEventListener('change', e => this.sendSettings({ bounce: e.target.checked }));
    $('#r-six').addEventListener('change', e => this.sendSettings({ sixExtra: e.target.checked }));
    $('#r-duel').addEventListener('change', e => this.sendSettings({ duels: e.target.checked }));
    $('#r-duel-mode').addEventListener('change', e => this.sendSettings({ duelMode: e.target.value }));
  }
}
