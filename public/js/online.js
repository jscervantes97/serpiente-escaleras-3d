// Cliente en línea: conexión WebSocket, lobby, salas y partida sincronizada.
import { $, esc } from './utils.js';
import { PLAYER_COLORS, DUEL_MODES, maxDiceFor, PIECES, pieceBadge, REACTION_MAX, MY_PHRASES_MAX, botName } from './config.js';
import { sfx } from './audio.js';
import { renderBoardConfig, renderShapePicker, renderPathPicker } from './boardconfig.js';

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
    this.profile = null;         // perfil de la cookie de sesión { name, gamesPlayed, wins, points }
    this.pendingAction = null;   // acción a ejecutar cuando el perfil quede listo (crear/unirse a sala)
    this.lastResults = null;     // puntos ganados en la última partida
    this.replaced = false;       // la sesión se abrió en otra pestaña/dispositivo
    this.inGame = false;
    this.retryTimer = null;
    this.bindDom();
    if (this.available) this.connect();
    else this.setStatus('offline');

    // al volver a la pestaña: reconectar de inmediato y retomar el control si estabas en automático
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !this.available || this.replaced) return;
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
    if (this.replaced) return;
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
      if (this.replaced) return;   // otra pestaña tomó la sesión: no reconectar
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
    $('#btn-myprofile').disabled = !this.available;
    document.querySelectorAll('.lobby-online').forEach(el => {
      el.textContent = s === 'online' ? el.textContent : map[s];
    });
  }

  /* ---------------- mensajes del servidor ---------------- */
  handle(msg) {
    switch (msg.t) {
      case 'welcome': {
        this.myId = msg.id;
        this.profile = msg.profile || null;
        this.renderProfile();
        this.pid = msg.pid;
        try { sessionStorage.setItem('sye3d-pid', msg.pid); } catch { /* sin almacenamiento */ }
        this.setBanner('#net-banner', false);
        if (msg.resumed) break;   // el servidor nos manda de vuelta a la partida ('start' con resume)
        const last = this.lastRoom;
        this.lastRoom = null;
        if (this.profile && this.pendingAction) {
          const action = this.pendingAction;
          this.pendingAction = null;
          action();
        } else if (this.pendingJoin && this.profile) {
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
        this.renderTop(msg.top || []);
        break;
      case 'profile':
        // el nombre cambió (desde ésta u otra pestaña)
        this.profile = msg.profile;
        this.name = msg.profile.name;
        if (!this.panel) this.renderProfile();
        break;
      case 'replaced':
        // esta sesión se abrió en otra pestaña o dispositivo: ésta se desconecta
        this.replaced = true;
        this.inGame = false;
        this.setBanner('#net-banner', true, '📱 Tu sesión se abrió en otra pestaña o ventana. <small>Recarga esta página para seguir jugando aquí.</small>');
        break;
      case 'results': {
        this.lastResults = msg.results;
        const mine = msg.results.find(r => r.p === this.mySeat);
        if (mine) {
          this.profile = { ...this.profile, ...mine.profile };
          if (!this.panel) this.renderProfile();
        }
        if (!$('#win').classList.contains('hidden')) this.showResults();
        break;
      }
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
        this.lastResults = null;
        $('#win-points').classList.add('hidden');
        clearTimeout(this.rejoinTimer);
        this.rejoinTimer = null;
        const board = this.h.buildBoard(msg.layout);
        this.players = msg.players;
        this.actor = msg.resume ? msg.resume.actor : null;
        this.robotWait = ['robot', 'wires', 'aim', 'hook', 'bowl'].includes(msg.resume?.phase);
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
        // ¿quedó esperando la elección de la ranita robot?
        const last = [...msg.events].reverse().find(e => e.t === 'await' || e.t === 'turn');
        if (last) this.robotWait = last.t === 'await' && ['robot', 'wires', 'aim', 'hook', 'bowl'].includes(last.ctx);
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
  requestAct(choice) {
    if (!this.players || this.sentAct || this.h.presenter.busy) return;
    if (this.robotWait && !choice) return;   // en la ranita robot, la bomba o el cañón sólo cuenta la elección
    if (this.amAway) this.resume();
    const p = this.players[this.actor];
    if (!p || p.id !== this.myId) return;
    this.sentAct = true;
    this.send(choice ? { t: 'act', choice } : { t: 'act' });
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

  /* ---------------- cuenta (nombre + contraseña; la sesión vive en una cookie) ---------------- */

  api(method, body) {
    return fetch('/api/session', {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    }).then(async res => ({ ok: res.ok, data: await res.json().catch(() => ({})) }));
  }

  /** Pestaña del formulario: 'login' (entrar) o 'register' (crear cuenta). */
  setAuthMode(mode) {
    this.authMode = mode;
    document.querySelectorAll('#auth-tabs [data-auth]').forEach(b => b.classList.toggle('active', b.dataset.auth === mode));
    $('#btn-profile').textContent = mode === 'register' ? '✨ Crear cuenta' : '🔓 Entrar';
    $('#lobby-pass').setAttribute('autocomplete', mode === 'register' ? 'new-password' : 'current-password');
    $('#auth-note').textContent = mode === 'register'
      ? 'Elige un nombre y una contraseña (mínimo 4 caracteres). Empiezas con 🪙 100 puntos y en cada partida en línea sumas el número de la casilla donde quedes.'
      : 'Entra con tu nombre y contraseña para jugar en línea y guardar tus estadísticas.';
  }

  /**
   * Ejecuta `action` cuando el jugador haya entrado a su cuenta. Si no ha entrado, usa el nombre y la
   * contraseña del formulario (el servidor pone la cookie) y reconecta para que el WebSocket use la sesión.
   */
  async withProfile(action) {
    if (this.profile) return action?.();
    const name = $('#lobby-name').value.trim();
    const password = $('#lobby-pass').value;
    if (name.length < 2) {
      this.flash('Escribe tu nombre (al menos 2 letras).');
      $('#lobby-name').focus();
      return;
    }
    if (password.length < 4) {
      this.flash('Escribe tu contraseña (mínimo 4 caracteres).');
      $('#lobby-pass').focus();
      return;
    }
    const mode = this.authMode || 'login';
    const btn = $('#btn-profile');
    btn.disabled = true;
    try {
      const { ok, data } = await this.api('POST', { mode, name, password });
      if (!ok || !data.profile) {
        this.flash(data.error || 'No se pudo entrar. Intenta de nuevo.');
        return;
      }
      $('#lobby-pass').value = '';
      this.name = data.profile.name;
      try { localStorage.setItem('sye3d-name', this.name); } catch { /* sin almacenamiento */ }
      this.profile = data.profile;
      this.renderProfile();
      this.h.ui.toast(`👋 ¡Hola, ${esc(this.name)}!`, mode === 'register' ? 'Empiezas con 🪙 100 puntos' : '');
      // reconectar para que el servidor lea la cookie nueva; al llegar 'welcome' se ejecuta la acción
      if (action) this.pendingAction = action;
      this.reconnect();
    } catch {
      this.flash('Sin conexión con el servidor.');
    } finally {
      btn.disabled = false;
    }
  }

  reconnect() {
    if (this.ws) this.ws.close();
    else this.connect();
  }

  /** Cierra la sesión en este dispositivo. */
  async logout() {
    if (this.room) this.leaveRoom?.();
    try { await this.api('DELETE'); } catch { /* sin conexión: igual se olvida aquí */ }
    this.profile = null;
    this.panel = null;
    this.renderProfile();
    this.setAuthMode('login');
    this.h.ui.toast('🚪 Cerraste tu sesión');
    this.reconnect();
  }

  renderProfile() {
    const p = this.profile;
    const stats = p ? `🪙 <b>${p.points}</b> pts · 🎮 ${p.gamesPlayed} · 🏆 ${p.wins}` : '';
    $('#profile-chip').classList.toggle('hidden', !p);
    if (p) $('#profile-chip').innerHTML = `👤 <b>${esc(p.name)}</b> · ${stats} <span class="chip-go">📊</span>`;
    $('#btn-myprofile').textContent = p ? '👤 Mi perfil' : '👤 Entrar a mi cuenta';
    $('#profile-card').classList.toggle('hidden', !p);
    $('#profile-form').classList.toggle('hidden', !!p);
    if (!p) return;
    const card = $('#profile-card');
    if (this.panel === 'rename') {
      card.innerHTML = `
        <div class="pc-name">✏️ Cambiar nombre</div>
        <div class="pc-rename">
          <input id="rename-input" class="text-input" maxlength="14" value="${esc(p.name)}" aria-label="Nuevo nombre" autocomplete="username" />
          <button id="rename-save" class="btn small primary">Guardar</button>
          <button class="btn small pc-cancel">Cancelar</button>
        </div>
        <p class="pc-note">Conservas tus puntos, partidas y estadísticas.</p>`;
      const inp = $('#rename-input');
      inp.focus();
      inp.select();
      return;
    }
    if (this.panel === 'phrases') {
      // editor de los mensajes personalizados del chat (borrador hasta pulsar Guardar)
      const list = this.phrDraft;
      card.innerHTML = `
        <div class="pc-name">💬 Mis mensajes para el chat</div>
        <div class="pp-list">${list.length ? list.map((t, i) => `
          <div class="pp-row">
            <input class="text-input pp-in" maxlength="${REACTION_MAX}" value="${esc(t)}" placeholder="Escribe un mensaje…" aria-label="Mensaje ${i + 1}" />
            <button class="pp-del" data-del="${i}" title="Quitar" aria-label="Quitar mensaje ${i + 1}">✕</button>
          </div>`).join('') : '<p class="pc-note">Todavía no tienes mensajes. Agrega los que más uses.</p>'}</div>
        ${list.length < MY_PHRASES_MAX ? '<button class="btn small pp-add">➕ Agregar mensaje</button>' : ''}
        <div class="pc-rename">
          <button id="phr-save" class="btn small primary">Guardar</button>
          <button class="btn small pc-cancel">Cancelar</button>
        </div>
        <p class="pc-note">Hasta ${MY_PHRASES_MAX} mensajes de ${REACTION_MAX} letras. En la partida te aparecen en el 💬, arriba de las frases de siempre.</p>`;
      return;
    }
    if (this.panel === 'password') {
      card.innerHTML = `
        <div class="pc-name">🔑 ${p.hasPassword ? 'Cambiar contraseña' : 'Ponle contraseña a tu cuenta'}</div>
        <div class="pc-rename">
          ${p.hasPassword ? '<input id="pass-current" class="text-input" type="password" maxlength="64" placeholder="Contraseña actual" autocomplete="current-password" />' : ''}
          <input id="pass-new" class="text-input" type="password" maxlength="64" placeholder="Contraseña nueva (mín. 4)" autocomplete="new-password" />
          <button id="pass-save" class="btn small primary">Guardar</button>
          <button class="btn small pc-cancel">Cancelar</button>
        </div>`;
      $(p.hasPassword ? '#pass-current' : '#pass-new').focus();
      return;
    }
    card.innerHTML = `
      <div class="pc-name">👤 ${esc(p.name)}
        <button id="rename-open" class="pc-edit" title="Cambiar nombre" aria-label="Cambiar nombre">✏️</button>
      </div>
      <div class="pc-stats">
        <span><b>${p.points}</b><small>puntos</small></span>
        <span><b>${p.gamesPlayed}</b><small>jugados</small></span>
        <span><b>${p.wins}</b><small>ganados</small></span>
        <span><b>${p.losses ?? Math.max(0, p.gamesPlayed - p.wins)}</b><small>perdidos</small></span>
      </div>
      ${p.hasPassword ? '' : '<p class="pc-warn">⚠️ Tu cuenta aún no tiene contraseña: ponle una para poder entrar desde otros dispositivos.</p>'}
      <div class="pc-actions">
        <button id="stats-open" class="btn small primary">📊 Mis estadísticas</button>
        <button id="phrases-open" class="btn small">💬 Mis mensajes${p.phrases?.length ? ` (${p.phrases.length})` : ''}</button>
        <button id="pass-open" class="btn small">🔑 ${p.hasPassword ? 'Contraseña' : 'Poner contraseña'}</button>
        <button id="logout" class="btn small">🚪 Salir</button>
      </div>`;
  }

  /** Guarda el nombre nuevo del perfil (el servidor revisa que no esté ocupado). */
  async rename() {
    const name = $('#rename-input').value.trim();
    if (name === this.profile.name) { this.panel = null; this.renderProfile(); return; }
    const btn = $('#rename-save');
    btn.disabled = true;
    try {
      const { ok, data } = await this.api('PATCH', { name });
      if (!ok || !data.profile) {
        this.flash(data.error || 'No se pudo cambiar el nombre.');
        btn.disabled = false;
        return;
      }
      this.profile = data.profile;
      this.name = data.profile.name;
      try { localStorage.setItem('sye3d-name', this.name); } catch { /* sin almacenamiento */ }
      this.panel = null;
      this.renderProfile();
      this.h.ui.toast(`✏️ ¡Ahora te llamas ${esc(this.name)}!`);
    } catch {
      this.flash('Sin conexión con el servidor.');
      btn.disabled = false;
    }
  }

  /** Lee lo escrito en el editor de mensajes (para no perderlo al agregar o quitar uno). */
  readPhrases() {
    this.phrDraft = [...document.querySelectorAll('#profile-card .pp-in')].map(i => i.value);
    return this.phrDraft;
  }

  openPhrases() {
    this.phrDraft = [...(this.profile.phrases || [])];
    if (!this.phrDraft.length) this.phrDraft.push('');
    this.panel = 'phrases';
    this.renderProfile();
    document.querySelector('#profile-card .pp-in')?.focus();
  }

  async savePhrases() {
    const phrases = this.readPhrases().map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const btn = $('#phr-save');
    btn.disabled = true;
    try {
      const { ok, data } = await this.api('PATCH', { phrases });
      if (!ok || !data.profile) {
        this.flash(data.error || 'No se pudieron guardar tus mensajes.');
        btn.disabled = false;
        return;
      }
      this.profile = data.profile;
      this.panel = null;
      this.renderProfile();
      this.h.ui.toast('💬 ¡Mensajes guardados!', `${data.profile.phrases.length} mensaje${data.profile.phrases.length === 1 ? '' : 's'} para el chat`);
    } catch {
      this.flash('Sin conexión con el servidor.');
      btn.disabled = false;
    }
  }

  async savePassword() {
    const current = $('#pass-current')?.value ?? '';
    const password = $('#pass-new').value;
    const btn = $('#pass-save');
    btn.disabled = true;
    try {
      const { ok, data } = await this.api('PATCH', { current, password });
      if (!ok || !data.profile) {
        this.flash(data.error || 'No se pudo cambiar la contraseña.');
        btn.disabled = false;
        return;
      }
      this.profile = data.profile;
      this.panel = null;
      this.renderProfile();
      this.h.ui.toast('🔑 ¡Contraseña guardada!');
    } catch {
      this.flash('Sin conexión con el servidor.');
      btn.disabled = false;
    }
  }

  /* ---------------- 📊 estadísticas del jugador ---------------- */
  async openStats() {
    const box = $('#stats');
    const body = box.querySelector('.stats-body');
    body.innerHTML = '<p class="note">Cargando tus estadísticas…</p>';
    box.classList.remove('hidden');
    try {
      const res = await fetch('/api/stats', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { body.innerHTML = `<p class="note">${esc(data.error || 'No se pudieron cargar.')}</p>`; return; }
      body.innerHTML = this.statsHtml(data.stats, data.profile);
    } catch {
      body.innerHTML = '<p class="note">Sin conexión con el servidor.</p>';
    }
  }

  statsHtml(s, p) {
    const who = (r, empty) => (r.count
      ? `${r.who.map(n => `<b>${esc(n)}</b>`).join(', ')} <small>(${r.count} duelo${r.count === 1 ? '' : 's'})</small>`
      : `<span class="muted">${empty}</span>`);
    const map = (m, f) => (m ? `<b>${esc(m.label)}</b> <small>(${f(m)})</small>` : '<span class="muted">Todavía ninguno</span>');
    const date = t => new Date(t).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const medal = pl => ['🥇', '🥈', '🥉'][pl - 1] || `${pl}°`;
    const head = `
      <div class="st-big">
        <span><b>${s.played}</b><small>jugados</small></span>
        <span class="good"><b>${s.won}</b><small>ganados</small></span>
        <span class="bad"><b>${s.lost}</b><small>perdidos</small></span>
        <span><b>${s.winRate}%</b><small>victorias</small></span>
        <span><b>🪙 ${p.points}</b><small>puntos</small></span>
      </div>
      <div class="hist-summary">
        <div class="hs good"><span>👶 A quién has traído más de hijo</span><div>${who(s.owns, 'A nadie todavía')}</div></div>
        <div class="hs bad"><span>😵 Quién te ha traído más de hijo</span><div>${who(s.ownedBy, 'Nadie todavía')}</div></div>
        <div class="hs"><span>🗺️ Tu mapa favorito</span><div>${map(s.favoriteMap, m => `${m.played} partida${m.played === 1 ? '' : 's'}`)}</div></div>
        <div class="hs"><span>🏆 Donde más has ganado</span><div>${map(s.bestMap, m => `${m.won} de ${m.played}`)}</div></div>
      </div>
      <p class="note">⚔️ Duelos: ${s.duelsWon} ganados · ${s.duelsLost} perdidos. "Traer de hijo" = ganarle duelos.</p>`;
    if (!s.played) return `${head}<p class="note">Todavía no tienes partidas guardadas. Juega una partida en línea y aquí verás tus estadísticas.</p>`;
    const rivals = s.rivals.length ? `
      <div class="hist-head"><span>Contra cada rival</span></div>
      <div class="hist-rivals"><table>
        <thead><tr><th>Rival</th><th title="Partidas juntos">🎮</th><th title="Duelos entre los dos">⚔️</th><th title="Duelos que le ganaste (lo trajiste de hijo)">👶</th><th title="Duelos que te ganó (te trajo de hijo)">😵</th></tr></thead>
        <tbody>${s.rivals.map(r => `<tr><td>${esc(r.name)}</td><td>${r.games}</td><td>${r.duels}</td><td>${r.won}</td><td>${r.lost}</td></tr>`).join('')}</tbody>
      </table></div>` : '';
    const maps = `
      <div class="hist-head"><span>Mapas</span></div>
      <div class="hist-rivals"><table>
        <thead><tr><th>Mapa</th><th>🎮 Jugadas</th><th>🏆 Ganadas</th></tr></thead>
        <tbody>${s.maps.map(m => `<tr><td>${esc(m.label)}</td><td>${m.played}</td><td>${m.won}</td></tr>`).join('')}</tbody>
      </table></div>`;
    const games = `
      <div class="hist-head"><span>Tus partidas</span><small>últimas ${s.recent.length}</small></div>
      <div class="st-games">${s.recent.map(g => `
        <div class="sg ${g.won ? 'won' : ''}">
          <div class="sg-top">
            <span class="sg-place">${medal(g.place)} <small>de ${g.players}</small></span>
            <span class="sg-map">${esc(g.map)}</span>
            <span class="sg-pts">+${g.earned} 🪙</span>
          </div>
          <div class="sg-sub">
            ${esc(date(g.endedAt))} · ${g.won ? '🏆 ¡Ganaste!' : `Quedaste en la ${g.finalPos ? `casilla ${g.finalPos}` : 'salida'}${g.winner ? ` · ganó ${esc(g.winner)}` : ''}`}
            · ⚔️ ${g.duelsWon}–${g.duelsLost}
            ${g.victim ? ` · 👶 trajiste de hijo a <b>${esc(g.victim.name)}</b> (${g.victim.n})` : ''}
            ${g.bully ? ` · 😵 te trajo de hijo <b>${esc(g.bully.name)}</b> (${g.bully.n})` : ''}
            · 🪜 ${g.stats.ladders || 0} · 🐍 ${g.stats.snakes || 0} · 🎲 ${g.stats.rolls || 0} tiros
          </div>
        </div>`).join('')}</div>`;
    return head + rivals + maps + games;
  }

  renderTop(top) {
    const el = $('#top-list');
    if (!top.length) {
      el.innerHTML = '<div class="empty">Todavía nadie ha jugado. ¡Sé el primero!</div>';
      return;
    }
    el.innerHTML = top.map((p, i) => `
      <div class="top-row ${this.profile && p.name === this.profile.name ? 'me' : ''}">
        <span class="m">${['🥇', '🥈', '🥉'][i] || `${i + 1}°`}</span>
        <span class="n">${esc(p.name)}</span>
        <span class="s">🏆 ${p.wins} · 🎮 ${p.gamesPlayed}</span>
        <span class="pts">🪙 ${p.points}</span>
      </div>`).join('');
  }

  /** Puntos que ganó cada quien en la partida que acaba de terminar (pantalla de victoria). */
  showResults() {
    const res = this.lastResults;
    if (!res || !this.players) return;
    this.lastResults = null;
    const rows = [...res].sort((a, b) => b.earned - a.earned).map(r => `
      <div class="wp ${r.p === this.mySeat ? 'me' : ''}">
        <span class="n">${esc(this.players[r.p]?.name ?? r.profile.name)}</span>
        <span class="e">+${r.earned}</span>
        <span class="t">🪙 ${r.profile.points}</span>
      </div>`).join('');
    $('#win-points').innerHTML = `<div class="wp-title">🪙 Puntos de esta partida</div>${rows}`;
    $('#win-points').classList.remove('hidden');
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
        ${pieceBadge(m.color, m.piece)}
        <span class="n">${esc(m.name)}${m.id === this.myId ? ' <small>(tú)</small>' : ''}</span>
        ${m.id === r.hostId ? '<span class="tag">👑 Anfitrión</span>' : ''}
      </div>`);
    for (let i = 0; i < st.cpus; i++) {
      rows.push(`
      <div class="member cpu">
        ${pieceBadge(r.cpuColors?.[i] ?? 0, 'pawn')}
        <span class="n">${esc(botName(i))}</span><span class="tag">🤖</span>
      </div>`);
    }
    $('#room-members').innerHTML = rows.join('');

    // tu ficha: color (los de otros jugadores aparecen ocupados) y tipo de pieza
    const me = r.members.find(m => m.id === this.myId);
    if (me) {
      const takenBy = new Map(r.members.filter(m => m !== me).map(m => [m.color, m.name]));
      $('#my-colors').innerHTML = PLAYER_COLORS.map((c, i) => `
        <button class="cswatch ${i === me.color ? 'active' : ''}" data-c="${i}" style="background:${c.css}"
          ${takenBy.has(i) || r.status !== 'waiting' ? 'disabled' : ''}
          title="${c.name}${takenBy.has(i) ? ` (lo tiene ${esc(takenBy.get(i))})` : ''}">${takenBy.has(i) ? '✕' : ''}</button>`).join('');
      $('#my-piece').innerHTML = Object.entries(PIECES).map(([k, pc]) => `
        <button data-k="${k}" class="${k === me.piece ? 'active' : ''}" title="${pc.name}" ${r.status !== 'waiting' ? 'disabled' : ''}>
          <span class="g">${pc.glyph}</span><small>${pc.name}</small></button>`).join('');
      $('#my-preview').innerHTML = pieceBadge(me.color, me.piece, 'big');
    }

    // ajustes
    document.querySelectorAll('#r-size button').forEach(b => {
      b.classList.toggle('active', +b.dataset.t === st.size);
      b.disabled = !host;
    });
    renderShapePicker($('#r-shape'), {
      shape: st.shape || 'vertical', editable: host && r.status === 'waiting',
      onChange: shape => this.sendSettings({ shape }),
    });
    renderPathPicker($('#r-path-wrap'), $('#r-path'), {
      shape: st.shape || 'vertical', path: st.path || 'zigzag', editable: host && r.status === 'waiting',
      onChange: path => this.sendSettings({ path }),
    });
    renderBoardConfig($('#r-board-config'), {
      total: st.size, counts: st.counts || null, editable: host && r.status === 'waiting',
      onChange: counts => this.sendSettings({ counts }),
    });
    $('#r-bc-host').textContent = host ? '' : '(solo el anfitrión lo cambia)';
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
    this.setAuthMode('login');
    $('#auth-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-auth]');
      if (b) { sfx.tick?.(); this.setAuthMode(b.dataset.auth); }
    });
    $('#profile-form').addEventListener('submit', e => { e.preventDefault(); sfx.unlock(); this.withProfile(null); });
    // tarjeta del perfil: estadísticas, cambiar nombre o contraseña, salir
    $('#profile-card').addEventListener('click', e => {
      if (e.target.closest('#rename-open')) { this.panel = 'rename'; this.renderProfile(); }
      else if (e.target.closest('#pass-open')) { this.panel = 'password'; this.renderProfile(); }
      else if (e.target.closest('.pc-cancel')) { this.panel = null; this.renderProfile(); }
      else if (e.target.closest('#rename-save')) this.rename();
      else if (e.target.closest('#pass-save')) this.savePassword();
      else if (e.target.closest('#stats-open')) this.openStats();
      else if (e.target.closest('#phrases-open')) this.openPhrases();
      else if (e.target.closest('.pp-add')) {
        this.readPhrases().push('');
        this.renderProfile();
        const ins = document.querySelectorAll('#profile-card .pp-in');
        ins[ins.length - 1]?.focus();
      }
      else if (e.target.closest('[data-del]')) {
        this.readPhrases().splice(+e.target.closest('[data-del]').dataset.del, 1);
        this.renderProfile();
      }
      else if (e.target.closest('#phr-save')) this.savePhrases();
      else if (e.target.closest('#logout')) this.logout();
    });
    $('#profile-card').addEventListener('keydown', e => {
      if (e.key === 'Escape') { this.panel = null; this.renderProfile(); return; }
      if (e.key !== 'Enter') return;
      if (e.target.id === 'rename-input') this.rename();
      if (e.target.id === 'pass-new' || e.target.id === 'pass-current') this.savePassword();
      if (e.target.classList.contains('pp-in')) this.savePhrases();
    });
    const stats = $('#stats');
    stats.addEventListener('click', e => { if (e.target === stats || e.target.closest('.stats-close')) stats.classList.add('hidden'); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && !stats.classList.contains('hidden')) stats.classList.add('hidden'); });
    this.h.presenter.onWin = () => this.showResults();
    $('#btn-create').addEventListener('click', () => {
      sfx.unlock();
      if (!this.connected) return this.flash('Sin conexión con el servidor.');
      this.withProfile(() => this.send({ t: 'createRoom' }));
    });
    const join = code => {
      sfx.unlock();
      if (!this.connected) return this.flash('Sin conexión con el servidor.');
      if (!code) return this.flash('Escribe el código de la sala.');
      this.withProfile(() => this.send({ t: 'joinRoom', code }));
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
    $('#my-colors').addEventListener('click', e => {
      const b = e.target.closest('[data-c]');
      if (b && !b.disabled) this.send({ t: 'prefs', color: +b.dataset.c });
    });
    $('#my-piece').addEventListener('click', e => {
      const b = e.target.closest('[data-k]');
      if (b && !b.disabled) this.send({ t: 'prefs', piece: b.dataset.k });
    });
    $('#r-bounce').addEventListener('change', e => this.sendSettings({ bounce: e.target.checked }));
    $('#r-six').addEventListener('change', e => this.sendSettings({ sixExtra: e.target.checked }));
    $('#r-duel').addEventListener('change', e => this.sendSettings({ duels: e.target.checked }));
    $('#r-duel-mode').addEventListener('change', e => this.sendSettings({ duelMode: e.target.value }));
  }
}
