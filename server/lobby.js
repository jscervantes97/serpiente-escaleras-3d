// Lobby, salas y partidas en línea. El servidor es la autoridad: corre el motor,
// decide los dados y manda los eventos a todos los jugadores de la sala.
import crypto from 'node:crypto';
import { generateLayout, maxDiceFor, BOARD_SIZES, PLAYER_COLORS, DUEL_MODES } from '../public/js/config.js';
import { Engine } from '../public/js/engine.js';

const MAX_PLAYERS = PLAYER_COLORS.length;   // 8
const CPU_DELAY = Number(process.env.CPU_DELAY_MS) || 700;        // ms antes de que tire la CPU (tras las animaciones)
const ACK_TIMEOUT = 12000;    // ms máximo esperando que los clientes terminen de animar
const AFK_TIMEOUT = 45000;    // ms antes de tirar automáticamente por un humano inactivo
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const cleanName = n => String(n ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14) || 'Jugador';

export class Lobby {
  constructor() {
    this.clients = new Map();   // id -> client
    this.rooms = new Map();     // code -> Room
  }

  connect(ws) {
    const client = { id: crypto.randomUUID(), ws, name: 'Jugador', room: null };
    this.clients.set(client.id, client);
    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg && typeof msg.t === 'string') this.handle(client, msg);
    });
    ws.on('close', () => this.disconnect(client));
    this.send(client, { t: 'welcome', id: client.id });
    this.broadcastOnline();
  }

  send(client, msg) {
    if (client.ws.open) client.ws.send(JSON.stringify(msg));
  }

  disconnect(client) {
    if (!this.clients.has(client.id)) return;
    this.clients.delete(client.id);
    if (client.room) client.room.leave(client);
    this.broadcastOnline();
  }

  handle(client, msg) {
    const room = client.room;
    switch (msg.t) {
      case 'hello':
        client.name = cleanName(msg.name);
        this.send(client, this.lobbyState());
        if (room) room.broadcastState();
        break;
      case 'createRoom': {
        if (room) room.leave(client);
        const r = new Room(this, this.newCode(), client);
        this.rooms.set(r.code, r);
        r.join(client);
        break;
      }
      case 'joinRoom': {
        const r = this.rooms.get(String(msg.code || '').toUpperCase().trim());
        if (!r) return this.send(client, { t: 'error', msg: 'No existe una sala con ese código.' });
        if (r === room) return;
        if (r.status !== 'waiting') return this.send(client, { t: 'error', msg: 'Esa sala ya está jugando.' });
        if (r.members.length + r.settings.cpus >= MAX_PLAYERS) return this.send(client, { t: 'error', msg: 'La sala está llena.' });
        if (room) room.leave(client);
        r.join(client);
        break;
      }
      case 'leaveRoom':
        if (room) room.leave(client);
        this.send(client, this.lobbyState());
        break;
      default:
        if (room) room.handle(client, msg);
    }
  }

  newCode() {
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    } while (this.rooms.has(code));
    return code;
  }

  lobbyState() {
    return {
      t: 'lobby',
      rooms: [...this.rooms.values()].map(r => ({
        code: r.code,
        host: r.host?.name ?? '',
        players: r.members.length + r.settings.cpus,
        max: MAX_PLAYERS,
        status: r.status,
        size: r.settings.size,
      })),
    };
  }

  broadcastLobby() {
    const state = this.lobbyState();
    for (const c of this.clients.values()) if (!c.room) this.send(c, state);
  }

  broadcastOnline() {
    let playing = 0;
    for (const r of this.rooms.values()) if (r.status === 'playing') playing += r.members.length;
    const msg = { t: 'online', count: this.clients.size, playing, rooms: this.rooms.size };
    for (const c of this.clients.values()) this.send(c, msg);
    this.broadcastLobby();
  }

  removeRoom(room) {
    room.clearTimers();
    this.rooms.delete(room.code);
    this.broadcastOnline();
  }
}

class Room {
  constructor(lobby, code, host) {
    this.lobby = lobby;
    this.code = code;
    this.host = host;
    this.members = [];
    this.status = 'waiting';    // 'waiting' | 'playing' | 'finished'
    this.settings = {
      size: 100, dice: 1, cpus: 0,
      bounce: true, sixExtra: true, duels: true, duelMode: 'random',
    };
    this.engine = null;
    this.seq = 0;
    this.pendingAcks = new Set();
    this.timers = {};
  }

  /* ---------- miembros ---------- */
  join(client) {
    client.room = this;
    this.members.push(client);
    this.broadcastState();
    this.lobby.broadcastOnline();
  }

  leave(client) {
    this.members = this.members.filter(m => m !== client);
    client.room = null;
    if (!this.members.length) return this.lobby.removeRoom(this);
    if (this.host === client) this.host = this.members[0];

    if (this.engine && this.status === 'playing') {
      const p = this.engine.players.find(pl => pl.id === client.id);
      if (p && !p.cpu) {
        p.cpu = true;   // la CPU juega por quien se fue
        this.broadcast({ t: 'events', seq: ++this.seq, events: [{ t: 'left', p: p.index }], actor: this.engine.actor });
        this.pendingAcks.delete(client.id);
        if (this.engine.actor === p.index) this.afterAnimations();
      }
      this.pendingAcks.delete(client.id);
      if (!this.pendingAcks.size) this.afterAnimations();
    } else if (this.settings.cpus + this.members.length > MAX_PLAYERS) {
      this.settings.cpus = MAX_PLAYERS - this.members.length;
    }
    this.broadcastState();
    this.lobby.broadcastOnline();
  }

  isConnected(id) { return this.members.some(m => m.id === id); }

  /* ---------- mensajes ---------- */
  handle(client, msg) {
    const isHost = client === this.host;
    switch (msg.t) {
      case 'settings':
        if (isHost && this.status === 'waiting') this.applySettings(msg.settings || {});
        break;
      case 'start':
        if (isHost && this.status === 'waiting') this.start();
        break;
      case 'act':
        if (this.status === 'playing') this.act(client);
        break;
      case 'ack':
        if (this.status === 'playing' && msg.seq === this.seq) {
          this.pendingAcks.delete(client.id);
          if (!this.pendingAcks.size) this.afterAnimations();
        }
        break;
      case 'backToRoom':
        if (isHost && this.status === 'finished') {
          this.status = 'waiting';
          this.engine = null;
          this.clearTimers();
          this.broadcastState();
          this.lobby.broadcastOnline();
        }
        break;
    }
  }

  applySettings(s) {
    const st = this.settings;
    if (BOARD_SIZES.includes(+s.size)) st.size = +s.size;
    if (Number.isInteger(+s.dice)) st.dice = Math.min(Math.max(1, +s.dice), maxDiceFor(st.size));
    st.dice = Math.min(st.dice, maxDiceFor(st.size));
    if (Number.isInteger(+s.cpus)) st.cpus = Math.min(Math.max(0, +s.cpus), MAX_PLAYERS - this.members.length);
    for (const k of ['bounce', 'sixExtra', 'duels']) if (typeof s[k] === 'boolean') st[k] = s[k];
    if (s.duelMode === 'random' || s.duelMode in DUEL_MODES) st.duelMode = s.duelMode;
    this.broadcastState();
    this.lobby.broadcastLobby();
  }

  publicState() {
    return {
      t: 'room',
      code: this.code,
      hostId: this.host?.id,
      status: this.status,
      settings: this.settings,
      members: this.members.map((m, i) => ({ id: m.id, name: m.name, color: i })),
      max: MAX_PLAYERS,
    };
  }

  broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const m of this.members) if (m.ws.open) m.ws.send(text);
  }

  broadcastState() { this.broadcast(this.publicState()); }

  /* ---------- partida ---------- */
  start() {
    const st = this.settings;
    const total = this.members.length + st.cpus;
    if (total < 2) {
      this.lobby.send(this.host, { t: 'error', msg: 'Se necesitan al menos 2 jugadores (puedes agregar CPU).' });
      return;
    }
    const layout = generateLayout(st.size);
    const players = [
      ...this.members.map((m, i) => ({ id: m.id, name: m.name, color: i, cpu: false })),
      ...Array.from({ length: st.cpus }, (_, i) => ({ id: null, name: `CPU ${i + 1}`, color: this.members.length + i, cpu: true })),
    ];
    const options = {
      bounce: st.bounce, sixExtra: st.sixExtra, duels: st.duels, duelMode: st.duelMode, dice: st.dice,
    };
    this.engine = new Engine({ layout, players, options });
    this.status = 'playing';
    this.seq = 0;
    this.broadcast({ t: 'start', layout, players, options });
    this.broadcastState();
    this.lobby.broadcastOnline();
    this.emit(this.engine.start());
  }

  emit(events) {
    this.clearTimers();
    this.seq++;
    this.broadcast({ t: 'events', seq: this.seq, events, actor: this.engine.actor });
    if (this.engine.phase === 'over') {
      this.status = 'finished';
      this.broadcastState();
      this.lobby.broadcastOnline();
      return;
    }
    // esperar a que todos terminen de ver las animaciones
    this.pendingAcks = new Set(this.members.map(m => m.id));
    this.timers.ack = setTimeout(() => this.afterAnimations(), ACK_TIMEOUT);
  }

  afterAnimations() {
    clearTimeout(this.timers.ack);
    if (!this.engine || this.engine.phase === 'over' || this.status !== 'playing') return;
    const a = this.engine.actor;
    const p = this.engine.players[a];
    clearTimeout(this.timers.cpu);
    clearTimeout(this.timers.afk);
    if (p.cpu || !this.isConnected(p.id)) {
      this.timers.cpu = setTimeout(() => this.doAct(a), CPU_DELAY);
    } else {
      this.timers.afk = setTimeout(() => this.doAct(a), AFK_TIMEOUT);
    }
  }

  act(client) {
    const a = this.engine.actor;
    if (a == null || this.engine.players[a].id !== client.id) return;
    this.doAct(a);
  }

  doAct(a) {
    if (!this.engine || this.engine.actor !== a) return;
    const events = this.engine.act(a);
    if (events) this.emit(events);
  }

  clearTimers() {
    Object.values(this.timers).forEach(clearTimeout);
    this.timers = {};
  }
}
