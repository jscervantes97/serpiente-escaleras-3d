// Lobby, salas y partidas en línea. El servidor es la autoridad: corre el motor,
// decide los dados y manda los eventos a todos los jugadores de la sala.
//
// Reconexión: cada navegador manda un identificador persistente (pid). Si un jugador se
// desconecta a media partida, su asiento se conserva y la CPU juega por él; al volver
// (mismo pid, o mismo nombre + código de sala) recupera su lugar.
//
// Perfiles: cada jugador en línea tiene un perfil (cookie de sesión). Su id es el pid, así que
// también puede volver a su partida aunque cierre la pestaña. Al terminar una partida, cada
// jugador humano suma a sus puntos el número de la casilla donde quedó.
import crypto from 'node:crypto';
import {
  generateLayout, maxDiceFor, BOARD_SIZES, DUEL_MODES, MAX_PLAYERS,
  PIECE_KEYS, validPiece, validColor, freeColor,
  sanitizeCounts, cellsNeeded, cellsAvailable, validShape, validPath, botName,
} from '../public/js/config.js';
import { Engine } from '../public/js/engine.js';
import { MatchHistory } from '../public/js/history.js';
import { addBotChat } from '../public/js/botchat.js';
import { publicProfile, ownProfile } from './profiles.js';

const CPU_DELAY = Number(process.env.CPU_DELAY_MS) || 700;      // ms antes de que tire la CPU
const ACK_TIMEOUT = 20000;                                      // ms máximo esperando animaciones
const AFK_TIMEOUT = Number(process.env.AFK_MS) || 45000;        // inactividad → modo automático
const EMPTY_TTL = Number(process.env.EMPTY_TTL_MS) || 10 * 60 * 1000; // partida sin nadie conectado
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const REACT_GAP = 1200;                                         // ms mínimos entre reacciones de un jugador
const REACT_MAX = 40;                                           // largo máximo de un mensaje escrito
const cleanReact = t => String(t ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, REACT_MAX);
const cleanName = n => String(n ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14) || 'Jugador';
const pubId = pid => crypto.createHash('sha256').update('sye3d:' + pid).digest('hex').slice(0, 16);
const validPid = pid => typeof pid === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(pid);

export class Lobby {
  constructor(profiles) {
    this.profiles = profiles;   // ProfileStore
    this.clients = new Map();   // id de conexión -> client
    this.rooms = new Map();     // código -> Room
  }

  connect(ws, profile = null) {
    // pid: identidad persistente (secreta); pub: identificador público que ven los demás
    // profile: perfil de la cookie de sesión (null si todavía no tiene)
    const client = { id: crypto.randomUUID(), pid: null, pub: null, ws, name: 'Jugador', room: null, profile };
    this.clients.set(client.id, client);
    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg && typeof msg.t === 'string') this.handle(client, msg);
    });
    ws.on('close', () => this.disconnect(client));
    this.broadcastOnline();
  }

  send(client, msg) {
    if (client.ws.open) client.ws.send(JSON.stringify(msg));
  }

  disconnect(client) {
    if (!this.clients.has(client.id)) return;
    this.clients.delete(client.id);
    if (client.room) client.room.leave(client, { disconnected: true });
    this.broadcastOnline();
  }

  handle(client, msg) {
    if (msg.t === 'hello') return this.hello(client, msg);
    if (!client.pid) return;   // primero hay que presentarse
    const room = client.room;
    if ((msg.t === 'createRoom' || msg.t === 'joinRoom') && !client.profile) {
      return this.send(client, { t: 'error', msg: 'Primero entra a tu cuenta (nombre y contraseña).' });
    }
    switch (msg.t) {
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
        if (r.status === 'playing') {
          // ¿es un jugador que vuelve a su asiento? (mismo pid o mismo nombre)
          const seat = r.reclaimableSeat(client);
          if (seat < 0) return this.send(client, { t: 'error', msg: 'Esa sala ya está jugando. Si eras parte de la partida, entra con el mismo nombre.' });
          if (room) room.leave(client);
          return r.rejoin(client, seat);
        }
        if (r.status !== 'waiting') return this.send(client, { t: 'error', msg: 'Esa sala ya terminó su partida.' });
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

  hello(client, msg) {
    client.name = client.profile ? client.profile.name : cleanName(msg.name);
    if (client.pid) {
      // ya se había presentado: sólo cambió su nombre
      this.send(client, this.lobbyState());
      if (client.room && client.room.status !== 'playing') client.room.broadcastState();
      return;
    }
    let pid;
    if (client.profile) {
      // con perfil, la identidad es el perfil: si ya estaba abierto en otra pestaña, ésta toma el control
      pid = client.profile.id;
      for (const other of [...this.clients.values()]) {
        if (other !== client && other.pid === pid) {
          this.send(other, { t: 'replaced' });
          other.ws.close();
          this.disconnect(other);
        }
      }
      this.profiles.touch(client.profile);
    } else {
      pid = validPid(msg.pid) ? msg.pid : null;
      // pestaña duplicada con el mismo pid: se le da uno nuevo
      if (pid && [...this.clients.values()].some(c => c !== client && c.pid === pid)) pid = null;
    }
    client.pid = pid || crypto.randomUUID();
    client.pub = pubId(client.pid);

    const found = this.findSeat(client.pid);
    this.send(client, {
      t: 'welcome', id: client.pub, pid: client.pid, resumed: !!found,
      profile: client.profile ? ownProfile(client.profile) : null,
    });
    if (found) found.room.rejoin(client, found.seat);
    else this.send(client, this.lobbyState());
  }

  /**
   * Un perfil cambió de nombre: se actualiza en sus conexiones, en la sala donde espera
   * y en el top. En una partida en curso se verá a partir de la siguiente.
   */
  profileRenamed(profile) {
    for (const c of this.clients.values()) {
      if (c.profile !== profile) continue;
      c.name = profile.name;
      this.send(c, { t: 'profile', profile: ownProfile(profile) });
      if (c.room && c.room.status !== 'playing') c.room.broadcastState();
    }
    this.broadcastLobby();
  }

  /** Asiento de una partida en curso que dejó este pid por desconexión. */
  findSeat(pid) {
    for (const room of this.rooms.values()) {
      if (room.status !== 'playing') continue;
      const seat = room.seats.findIndex(s => s.human && s.pid === pid && !s.left && !room.isConnected(pid));
      if (seat >= 0) return { room, seat };
    }
    return null;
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
        host: r.host?.name ?? r.seats?.find(s => s.human)?.name ?? '',
        players: r.status === 'playing' ? r.seats.length : r.members.length + r.settings.cpus,
        max: MAX_PLAYERS,
        status: r.status,
        size: r.settings.size,
      })),
      top: this.profiles.leaderboard(5),
    };
  }

  broadcastLobby() {
    const state = this.lobbyState();
    for (const c of this.clients.values()) if (c.pid && !c.room) this.send(c, state);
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
    this.members = [];          // clientes conectados ahora mismo
    this.status = 'waiting';    // 'waiting' | 'playing' | 'finished'
    this.settings = {
      size: BOARD_SIZES[0], dice: 1, cpus: 0,
      bounce: true, sixExtra: true, duels: true, duelMode: 'random',
      counts: null,             // null = contenido predeterminado; objeto = personalizado
      shape: 'vertical',        // forma del tablero
      path: 'zigzag',           // recorrido de los rectangulares: zigzag o caracol
    };
    this.engine = null;
    this.seats = null;          // [{ pid, pub, name, human, away, left }] alineado con engine.players
    this.seq = 0;
    this.pendingAcks = new Set();
    this.timers = {};
    this.paused = false;
  }

  isConnected(pid) { return this.members.some(m => m.pid === pid); }
  seatOf(client) { return this.seats ? this.seats.findIndex(s => s.human && s.pid === client.pid) : -1; }

  /* ---------- miembros ---------- */
  join(client) {
    client.room = this;
    // color y ficha: los de su perfil si el color está libre; si no, el primer color libre
    const taken = new Set(this.members.map(m => m.color));
    client.color = freeColor(taken, validColor(client.profile?.color));
    client.piece = validPiece(client.profile?.piece);
    this.members.push(client);
    this.broadcastState();
    this.lobby.broadcastOnline();
  }

  leave(client, { disconnected = false } = {}) {
    if (!this.members.includes(client)) return;
    this.members = this.members.filter(m => m !== client);
    client.room = null;

    if (this.status === 'playing') {
      const i = this.seatOf(client);
      if (i >= 0 && !this.seats[i].left) {
        // desconexión: asiento reservado (vuelve solo); salida voluntaria: puede volver con el código
        this.seats[i].away = true;
        if (!disconnected) this.seats[i].left = true;
        this.broadcast({ t: 'presence', p: i, away: true, reason: disconnected ? 'disconnected' : 'left' });
      }
      this.pendingAcks.delete(client.pid);
      if (this.host === client) this.host = this.members[0] || null;
      if (!this.members.length) {
        // nadie conectado: pausar la partida un rato por si vuelven
        this.paused = true;
        this.clearTimers();
        this.timers.empty = setTimeout(() => this.lobby.removeRoom(this), EMPTY_TTL);
      } else if (!this.pendingAcks.size) {
        this.afterAnimations();
      }
      this.broadcastState();
      this.lobby.broadcastOnline();
      return;
    }

    if (!this.members.length) return this.lobby.removeRoom(this);
    if (this.host === client) this.host = this.members[0];
    if (this.settings.cpus + this.members.length > MAX_PLAYERS) {
      this.settings.cpus = MAX_PLAYERS - this.members.length;
    }
    this.broadcastState();
    this.lobby.broadcastOnline();
  }

  /** Asiento que este cliente puede recuperar entrando con el código (mismo pid o mismo nombre). */
  reclaimableSeat(client) {
    if (!this.seats) return -1;
    const free = s => s.human && !this.isConnected(s.pid);
    let i = this.seats.findIndex(s => free(s) && s.pid === client.pid);
    if (i < 0) {
      i = this.seats.findIndex(s => free(s) && s.name.toLowerCase() === client.name.toLowerCase()
        && (!s.profileId || s.profileId === client.profile?.id));
    }
    return i;
  }

  /** Un jugador vuelve a su asiento en la partida en curso. */
  rejoin(client, i) {
    clearTimeout(this.timers.empty);
    const seat = this.seats[i];
    if (seat.pid !== client.pid) {
      // recuperado por nombre: el asiento pasa a la nueva identidad
      seat.pid = client.pid;
      seat.pub = client.pub;
      seat.profileId = client.profile?.id ?? seat.profileId;
      this.players[i].id = client.pub;
      this.engine.players[i].id = client.pub;
    }
    seat.away = false;
    seat.left = false;
    client.color = this.players[i].color;   // conserva su color y ficha de esta partida
    client.piece = this.players[i].piece;
    client.room = this;
    this.members.push(client);
    if (!this.host || !this.members.includes(this.host)) this.host = client;

    this.lobby.send(client, {
      t: 'start', layout: this.layout, players: this.players, options: this.options,
      resume: this.snapshot(),
    });
    this.broadcast({ t: 'presence', p: i, away: false, reason: 'back' });
    this.broadcastState();
    this.lobby.broadcastOnline();
    if (this.paused) {
      this.paused = false;
      this.afterAnimations();
    }
  }

  snapshot() {
    const e = this.engine;
    return {
      positions: e.players.map(p => p.pos),
      frozen: e.players.map(p => p.frozen),
      frozenKind: e.players.map(p => p.frozenKind),
      away: this.seats.map(s => s.away),
      left: this.seats.map(s => s.left),
      current: e.current,
      order: e.order,
      phase: e.phase,
      actor: e.actor,
      duel: e.duel ? { a: e.duel.a, b: e.duel.b, mode: e.duel.mode, ra: e.duel.ra, rb: e.duel.rb } : null,
      robot: e.robotPending ? { ...e.robotPending } : null,
      pending: e.pendingView(),
    };
  }

  /* ---------- mensajes ---------- */
  handle(client, msg) {
    const isHost = client === this.host;
    switch (msg.t) {
      case 'prefs':
        if (this.status === 'waiting') this.setPrefs(client, msg);
        break;
      case 'settings':
        if (isHost && this.status === 'waiting') this.applySettings(msg.settings || {});
        break;
      case 'start':
        if (isHost && this.status === 'waiting') this.start();
        break;
      case 'act':
        if (this.status === 'playing') this.act(client, msg.choice);
        break;
      case 'resume':
        if (this.status === 'playing') this.wakeUp(client);
        break;
      case 'react':
        this.react(client, msg.text);
        break;
      case 'ack':
        if (this.status === 'playing' && msg.seq === this.seq) {
          this.pendingAcks.delete(client.pid);
          if (!this.pendingAcks.size) this.afterAnimations();
        }
        break;
      case 'backToRoom':
        if (isHost && this.status === 'finished') {
          this.status = 'waiting';
          this.engine = null;
          this.seats = null;
          this.clearTimers();
          this.broadcastState();
          this.lobby.broadcastOnline();
        }
        break;
    }
  }

  applySettings(s) {
    const st = this.settings;
    if (BOARD_SIZES.includes(+s.size) && +s.size !== st.size) {
      st.size = +s.size;
      st.counts = null;   // al cambiar de tamaño vuelve al contenido predeterminado
    }
    if (typeof s.shape === 'string') {
      if (s.shape === 'spiral') st.path = 'spiral';
      st.shape = validShape(s.shape);
    }
    if (typeof s.path === 'string') st.path = validPath(s.path);
    if (s.counts === null) st.counts = null;
    else if (s.counts && typeof s.counts === 'object') {
      const c = sanitizeCounts(st.size, s.counts);
      if (cellsNeeded(c) <= cellsAvailable(st.size)) st.counts = c;   // si no cabe, se ignora
    }
    if (Number.isInteger(+s.dice)) st.dice = Math.min(Math.max(1, +s.dice), maxDiceFor(st.size));
    st.dice = Math.min(st.dice, maxDiceFor(st.size));
    if (Number.isInteger(+s.cpus)) st.cpus = Math.min(Math.max(0, +s.cpus), MAX_PLAYERS - this.members.length);
    for (const k of ['bounce', 'sixExtra', 'duels']) if (typeof s[k] === 'boolean') st[k] = s[k];
    if (s.duelMode === 'random' || s.duelMode in DUEL_MODES) st.duelMode = s.duelMode;
    this.broadcastState();
    this.lobby.broadcastLobby();
  }

  /** Un jugador elige su color y/o su ficha (en la sala, antes de empezar). */
  setPrefs(client, msg) {
    const color = validColor(msg.color);
    if (color != null && color !== client.color) {
      if (this.members.some(m => m !== client && m.color === color)) {
        return this.lobby.send(client, { t: 'error', msg: 'Ese color ya lo tiene otro jugador.' });
      }
      client.color = color;
    }
    if (typeof msg.piece === 'string') client.piece = validPiece(msg.piece);
    if (client.profile) this.lobby.profiles.setPrefs(client.profile, { color: client.color, piece: client.piece });
    this.broadcastState();
  }

  /** Colores para las CPU: los primeros que no usen los jugadores. */
  cpuColors() {
    const taken = new Set(this.members.map(m => m.color));
    return Array.from({ length: this.settings.cpus }, () => {
      const c = freeColor(taken);
      taken.add(c);
      return c;
    });
  }

  publicState() {
    return {
      t: 'room',
      code: this.code,
      hostId: this.host?.pub,
      status: this.status,
      settings: this.settings,
      members: this.members.map(m => ({ id: m.pub, name: m.name, color: m.color, piece: m.piece })),
      cpuColors: this.cpuColors(),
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
    if (this.members.length + st.cpus < 2) {
      this.lobby.send(this.host, { t: 'error', msg: 'Se necesitan al menos 2 jugadores (puedes agregar CPU).' });
      return;
    }
    this.seats = [
      ...this.members.map(m => ({ pid: m.pid, pub: m.pub, profileId: m.profile?.id ?? null, name: m.name, human: true, away: false, left: false })),
      ...Array.from({ length: st.cpus }, (_, i) => ({ pid: null, pub: null, name: botName(i), human: false, away: false, left: false })),
    ];
    const cpuColors = this.cpuColors();
    this.players = this.seats.map((s, i) => {
      const m = this.members[i];
      return s.human
        ? { id: s.pub, name: s.name, color: m.color, piece: m.piece, cpu: false }
        : { id: null, name: s.name, color: cpuColors[i - this.members.length], piece: PIECE_KEYS[crypto.randomInt(PIECE_KEYS.length)], cpu: true };
    });
    this.layout = generateLayout(st.size, st.counts, st.shape, st.path);
    this.options = { bounce: st.bounce, sixExtra: st.sixExtra, duels: st.duels, duelMode: st.duelMode, dice: st.dice };
    this.engine = new Engine({ layout: this.layout, players: this.players, options: this.options });
    this.history = new MatchHistory();   // duelos y ataques de la partida (para guardar las estadísticas)
    this.history.reset(this.players);
    this.startedAt = Date.now();
    this.status = 'playing';
    this.seq = 0;
    this.paused = false;
    this.recorded = false;
    this.broadcast({ t: 'start', layout: this.layout, players: this.players, options: this.options });
    this.broadcastState();
    this.lobby.broadcastOnline();
    this.emit(this.engine.start());
  }

  emit(events) {
    this.clearTimers();
    this.seq++;
    for (const ev of events) { try { this.history?.record(ev); } catch (err) { console.error('historial:', err.message); } }
    events = addBotChat(events, this.players);   // los bots comentan la jugada (lo decide el servidor: todos ven lo mismo)
    this.broadcast({ t: 'events', seq: this.seq, events, actor: this.engine.actor });
    if (this.engine.phase === 'over') {
      this.status = 'finished';
      this.recordResults();
      this.broadcastState();
      this.lobby.broadcastOnline();
      if (!this.members.length) this.lobby.removeRoom(this);
      return;
    }
    if (this.paused) return;
    // esperar a que todos terminen de ver las animaciones
    this.pendingAcks = new Set(this.members.map(m => m.pid));
    this.timers.ack = setTimeout(() => this.afterAnimations(), ACK_TIMEOUT);
    if (!this.pendingAcks.size) this.afterAnimations();
  }

  /** Suma puntos y estadísticas a los perfiles: puntos = casilla donde quedó cada quien. */
  recordResults() {
    if (this.recorded) return;
    this.recorded = true;
    const e = this.engine;
    const results = [];
    this.seats.forEach((s, i) => {
      if (s.human && s.profileId) results.push({ seat: i, profileId: s.profileId, finalPos: e.players[i].pos, won: i === e.winner });
    });
    const saved = this.lobby.profiles.recordGame(results);
    const bySeat = saved.map(r => ({ p: results.find(x => x.profileId === r.profileId).seat, earned: r.earned, profile: r.profile }));
    this.saveMatch(bySeat);
    this.broadcast({ t: 'results', results: bySeat });
    this.lobby.broadcastLobby();   // el top de jugadores cambió
  }

  /** Guarda la partida (mapa, lugar de cada quien, duelos contra cada rival…) para las estadísticas del perfil. */
  saveMatch(earnedBySeat) {
    const e = this.engine;
    if (!this.seats.some(s => s.human && s.profileId)) return;   // sin jugadores con perfil no hay a quién guardarle
    const order = e.players.map((p, i) => i).sort((a, b) => (b === e.winner) - (a === e.winner) || e.players[b].pos - e.players[a].pos);
    const H = this.history;
    const match = {
      id: crypto.randomUUID(),
      code: this.code,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      turns: H?.turn || 0,
      map: { size: this.layout.total, shape: this.layout.shape || 'vertical', path: this.layout.path || 'zigzag' },
      options: this.options,
      winner: e.winner,
      players: this.seats.map((s, i) => {
        const vs = H ? H.vsOf(i) : [];
        return {
          seat: i, profileId: s.human ? s.profileId || null : null, name: s.name, cpu: !s.human,
          finalPos: e.players[i].pos, place: order.indexOf(i) + 1, won: i === e.winner,
          earned: earnedBySeat.find(r => r.p === i)?.earned || 0,
          duelsWon: vs.reduce((a, v) => a + v.won, 0), duelsLost: vs.reduce((a, v) => a + v.lost, 0),
          stats: { ...e.players[i].stats },
          vs,
        };
      }),
    };
    this.lobby.profiles.store.addMatch(match).catch(err => console.error('No se pudo guardar la partida:', err.message));
  }

  /** ¿La CPU juega por este asiento? */
  autoplay(i) {
    const s = this.seats[i];
    return !s.human || s.away || !this.isConnected(s.pid);
  }

  afterAnimations() {
    clearTimeout(this.timers.ack);
    if (!this.engine || this.engine.phase === 'over' || this.status !== 'playing' || this.paused) return;
    const a = this.engine.actor;
    clearTimeout(this.timers.cpu);
    clearTimeout(this.timers.afk);
    if (this.autoplay(a)) {
      this.timers.cpu = setTimeout(() => this.doAct(a), CPU_DELAY);
    } else {
      // humano inactivo: pasa a modo automático hasta que vuelva a interactuar
      this.timers.afk = setTimeout(() => {
        if (this.engine?.actor !== a) return;
        this.seats[a].away = true;
        this.broadcast({ t: 'presence', p: a, away: true, reason: 'idle' });
        this.doAct(a);
      }, AFK_TIMEOUT);
    }
  }

  /** El jugador vuelve a tomar el control (estaba en automático). */
  wakeUp(client) {
    const i = this.seatOf(client);
    if (i < 0 || !this.seats[i].away) return;
    this.seats[i].away = false;
    this.seats[i].left = false;
    this.broadcast({ t: 'presence', p: i, away: false, reason: 'back' });
    // si la CPU estaba por tirar en su lugar, ahora le toca a él
    if (this.engine.actor === i && !this.pendingAcks.size) this.afterAnimations();
  }

  /**
   * choice: ranita robot { dir, jumps }, cable de la bomba { wire } o a quién dispara el cañón { target }
   * (el motor la valida).
   */
  act(client, choice) {
    const i = this.seatOf(client);
    if (i < 0) return;
    if (this.seats[i].away) this.wakeUp(client);
    let c;
    if (choice && typeof choice === 'object') {
      c = {};
      for (const k of ['dir', 'jumps', 'wire', 'target', 'rand']) if (k in choice) c[k] = Number(choice[k]);
    }
    if (this.engine.actor === i) this.doAct(i, c);
  }

  /** Reacción (emoji o mensaje) de un jugador: se reenvía a toda la sala. */
  react(client, raw) {
    if (!this.seats || this.status === 'waiting' || typeof raw !== 'string') return;
    const p = this.seatOf(client);
    const text = cleanReact(raw);
    if (p < 0 || !text) return;
    const now = Date.now();
    if (now - (client.lastReact || 0) < REACT_GAP) return;
    client.lastReact = now;
    this.broadcast({ t: 'react', p, text });
  }

  doAct(a, choice) {
    if (!this.engine || this.engine.actor !== a) return;
    const events = this.engine.act(a, choice);
    if (events) this.emit(events);
  }

  clearTimers() {
    Object.values(this.timers).forEach(clearTimeout);
    this.timers = {};
  }
}
