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
    this.bindDom();
    if (this.available) this.connect();
    else this.setStatus('offline');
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
      this.send({ t: 'hello', name: this.name || 'Invitado' });
      if (this.pendingJoin && this.name) this.joinPending();
    };
    ws.onmessage = e => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.handle(msg);
    };
    ws.onclose = () => {
      const wasInRoom = !!this.room;
      this.connected = false;
      this.ws = null;
      this.myId = null;
      this.setStatus('offline');
      if (wasInRoom) {
        this.room = null;
        this.players = null;
        this.h.ui.toast('🔌 Conexión perdida', 'Intentando reconectar…');
        if (['room', 'game'].includes(this.h.currentScreen())) this.h.showScreen('lobby');
      }
      this.scheduleRetry();
    };
  }

  scheduleRetry() {
    this.retry = Math.min(this.retry + 1, 6);
    setTimeout(() => this.connect(), 1000 * this.retry);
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
      case 'welcome':
        this.myId = msg.id;
        break;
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
        if (msg.status === 'waiting' && (screen === 'lobby' || screen === 'game' || !prev)) {
          $('#win').classList.add('hidden');
          this.h.showScreen('room');
        }
        if (msg.status === 'finished') this.updateWinButtons();
        break;
      }
      case 'error':
        this.flash(msg.msg);
        break;
      case 'start': {
        const board = this.h.buildBoard(msg.layout);
        this.players = msg.players;
        this.actor = null;
        this.sentAct = false;
        this.h.presenter.begin(board, msg.players, msg.options,
          i => !!this.players && this.players[i].id === this.myId);
        this.h.enterGame(board);
        break;
      }
      case 'events': {
        if (!this.players) return;
        this.actor = msg.actor;
        this.sentAct = false;
        msg.events.forEach(e => { if (e.t === 'left') this.players[e.p].cpu = true; });
        const seq = msg.seq;
        this.h.presenter.play(msg.events).then(() => this.send({ t: 'ack', seq }));
        break;
      }
    }
  }

  /** El usuario quiere tirar (botón, duelo o Espacio). */
  requestAct() {
    if (!this.players || this.sentAct || this.h.presenter.busy) return;
    const p = this.players[this.actor];
    if (!p || p.id !== this.myId) return;
    this.sentAct = true;
    this.send({ t: 'act' });
  }

  isHost() { return this.room && this.room.hostId === this.myId; }

  leaveRoom() {
    this.send({ t: 'leaveRoom' });
    this.room = null;
    this.players = null;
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
