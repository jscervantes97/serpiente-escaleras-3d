// Motor de reglas puro (sin Three.js ni DOM): se usa igual en el navegador (modo local)
// y en el servidor (modo en línea). Cada acción devuelve una lista de eventos que el
// cliente anima con el Presenter.
import {
  DUEL_MODES, MYSTERY_EVENTS, FROG_DIRS, FROG_MAX_JUMPS,
  CANNON_BOUNCES, CANNON_FREEZE, CANNON_AIM, BOMB_CHANCE, BOMB_MAX_JUMPS, BOMB_STUN,
} from './config.js';

const MAX_CHAIN = 6;   // máximo de casillas especiales encadenadas en una misma jugada

/**
 * Camino de un brinco de ranita: desde `pos`, `jumps` casillas en la dirección `dirIdx`
 * (rebota en las orillas). Función pura: la usan el motor y la vista previa de la ranita robot.
 */
export function frogPath(layout, pos, dirIdx, jumps) {
  const { cols, rows } = layout;
  let row = Math.floor((pos - 1) / cols);
  let col = (pos - 1) % cols;
  if (row % 2 === 1) col = cols - 1 - col;
  let { dr, dc } = FROG_DIRS[dirIdx];
  const path = [], bounces = [];
  for (let k = 0; k < jumps; k++) {
    let bounced = false;
    if (col + dc < 0 || col + dc >= cols) { dc = -dc; bounced = true; }
    if (row + dr < 0 || row + dr >= rows) { dr = -dr; bounced = true; }
    if (bounced) bounces.push(k);
    row += dr;
    col += dc;
    path.push(row * cols + (row % 2 === 1 ? cols - 1 - col : col) + 1);
  }
  return { path, bounces };
}

const sum = a => a.reduce((x, y) => x + y, 0);

/*
  Eventos:
  { t:'draw', rounds:[{players, rolls}], order } sorteo inicial del orden de turnos
  { t:'turn', p }                              turno de p
  { t:'dice', p, values, ctx:'move'|'duel', side? }
  { t:'stuck', p, need }                       se pasó y no hay rebote
  { t:'move', p, from, path:[...], bounced }   caminar casilla por casilla (path puede ir hacia atrás)
  { t:'ladder'|'snake'|'pipe', p, from, to }
  { t:'duelStart', a, b, mode, spin, cell }
  { t:'await', p, ctx:'duel', side }           esperando que p tire en el duelo
  { t:'duelTie' }
  { t:'duelResult', winner, loser, winSide, mode, wSum, lSum }
  { t:'toStart', p, from }                     el perdedor vuela a la salida
  { t:'freeze', p }
  { t:'frozenSkip', p, unfreeze, kind:'ice'|'stun' }   pierde el turno (congelado en duelo o aturdido)
  { t:'cannon', p, at, mode:'shoot', target, hit:[target], turns }   bala directa a un jugador al azar
  { t:'bomb', p, at, dir, jumps, path, bounces, turns }   bomba escondida: lo lanza y queda aturdido
  { t:'extra', p, multi }
  { t:'win', p, stats }
  { t:'mystery', p, cell, key, moves:[{p, from, to}], target?, pair?, zone?, cell?, roll? }
  { t:'frog', p, at, dir, jumps, path:[...], bounces:[índices de path donde rebotó], special }
  { t:'spoon', p, at, to }                     la cuchara-catapulta lanza a p a una casilla al azar
  { t:'robotStart', p, at }                    cayó en ranita robot: espera a que elija (await ctx:'robot')
  { t:'frog', ..., robot:true, auto }          brinco de ranita robot (elegido por el jugador o automático)
  { t:'cannon', p, at, mode:'launch', target, to }       el cañón lo dispara a la casilla de otro jugador
  { t:'cannon', p, at, mode:'ball', bounces:[5 casillas], hit:[jugadores], turns }  bala que rebota
*/

export class Engine {
  /**
   * @param layout   resultado de generateLayout()
   * @param players  [{ id?, name, color (índice), cpu }]
   * @param options  { bounce, sixExtra, duels, duelMode, dice }
   */
  constructor({ layout, players, options, rng = Math.random }) {
    this.layout = layout;
    this.total = layout.total;
    this.pipeSet = new Set(layout.pipes);
    this.mysterySet = new Set(layout.mystery || []);
    this.frogSet = new Set(layout.frogs || []);
    this.robotSet = new Set(layout.robots || []);
    this.cannonSet = new Set(layout.cannons || []);
    this.robotPending = null;   // { p, at } mientras el jugador elige el brinco de la ranita robot
    this.canPause = false;      // sólo durante el movimiento del turno se puede pausar para elegir
    this.spoonSet = new Set(layout.spoons || []);
    this.options = { bounce: true, sixExtra: true, duels: true, duelMode: 'random', dice: 1, ...options };
    this.rng = rng;
    this.players = players.map((p, i) => ({
      id: p.id ?? null, name: p.name, color: p.color, cpu: !!p.cpu,
      index: i, pos: 0, frozen: 0, frozenKind: null,
      stats: { rolls: 0, ladders: 0, snakes: 0, pipes: 0, frogs: 0, spoons: 0, robots: 0, cannons: 0, duelsWon: 0, duelsLost: 0 },
    }));
    this.order = this.players.map((_, i) => i);   // orden de turnos (lo decide el sorteo)
    this.current = 0;
    this.phase = 'turn';      // 'turn' | 'duel' | 'over'
    this.duel = null;
    this.winner = null;
  }

  rint(a, b) { return a + Math.floor(this.rng() * (b - a + 1)); }
  rollDice() { return Array.from({ length: this.options.dice }, () => this.rint(1, 6)); }

  /** Índice del jugador que debe tirar ahora (null si terminó). */
  get actor() {
    if (this.phase === 'turn') return this.current;
    if (this.phase === 'duel') return this.duel.ra == null ? this.duel.a : this.duel.b;
    if (this.phase === 'robot') return this.robotPending.p;
    return null;
  }

  /** Sorteo inicial: todos tiran un dado; el más alto empieza. Los empatados vuelven a tirar entre ellos. */
  start() {
    const rounds = [];
    const resolve = group => {
      if (group.length < 2) return group;
      const rolls = group.map(() => this.rint(1, 6));
      rounds.push({ players: group, rolls });
      const out = [];
      for (let v = 6; v >= 1; v--) out.push(...resolve(group.filter((_, k) => rolls[k] === v)));
      return out;
    };
    this.order = resolve(this.players.map((_, i) => i));
    this.current = this.order[0];
    return [{ t: 'draw', rounds, order: [...this.order] }, { t: 'turn', p: this.current }];
  }

  /** Siguiente jugador según el orden del sorteo. */
  nextOf(i) { return this.order[(this.order.indexOf(i) + 1) % this.order.length]; }

  /**
   * El jugador `pi` actúa. Devuelve eventos, o null si no le toca.
   * choice: sólo en la fase 'robot' → { dir, jumps } (sin choice, se elige el mejor brinco solo).
   */
  act(pi, choice) {
    if (this.phase === 'over' || pi !== this.actor) return null;
    this.chain = 0;
    if (this.phase === 'robot') return this.robotChoose(pi, choice);
    return this.phase === 'turn' ? this.turnRoll(pi) : this.duelRoll(pi);
  }

  turnRoll(pi) {
    const ev = [];
    const p = this.players[pi];
    const values = this.rollDice();
    p.stats.rolls++;
    this.mysteryHit = false;
    this.forceDuel = false;
    ev.push({ t: 'dice', p: pi, values, ctx: 'move' });
    this.canPause = true;
    const moved = this.move(p, sum(values), ev);
    this.canPause = false;
    this.turnCtx = { values, moved };
    if (this.robotPending) return this.awaitRobot(ev);
    return this.afterMove(pi, ev);
  }

  /** Lo que sigue después de mover en el turno: ¿ganó?, ¿duelo?, siguiente turno. */
  afterMove(pi, ev) {
    const p = this.players[pi];
    const { values, moved } = this.turnCtx;
    if (this.checkWin(ev)) return ev;

    const duels = this.options.duels || this.forceDuel;   // el cañón arma el duelo aunque estén apagados
    if (moved && !this.mysteryHit && duels && p.pos > 0 && p.pos < this.total) {
      const rivals = this.players.filter(o => o !== p && o.pos === p.pos);
      if (rivals.length) {
        const rival = rivals[this.rint(0, rivals.length - 1)];
        const keys = Object.keys(DUEL_MODES);
        const fixed = this.options.duelMode in DUEL_MODES;
        const mode = fixed ? this.options.duelMode : keys[this.rint(0, keys.length - 1)];
        this.duel = { a: pi, b: rival.index, mode, ra: null, rb: null, values };
        this.phase = 'duel';
        ev.push({ t: 'duelStart', a: pi, b: rival.index, mode, spin: !fixed, cell: p.pos });
        ev.push({ t: 'await', p: pi, ctx: 'duel', side: 0 });
        return ev;
      }
    }
    this.endTurn(values, ev);
    return ev;
  }

  duelRoll(pi) {
    const ev = [];
    const d = this.duel;
    const values = this.rollDice();
    const s = sum(values);
    const side = d.ra == null ? 0 : 1;
    ev.push({ t: 'dice', p: pi, values, ctx: 'duel', side });

    if (side === 0) {
      d.ra = s;
      ev.push({ t: 'await', p: d.b, ctx: 'duel', side: 1 });
      return ev;
    }
    d.rb = s;
    if (d.ra === d.rb) {
      d.ra = d.rb = null;
      ev.push({ t: 'duelTie' });
      ev.push({ t: 'await', p: d.a, ctx: 'duel', side: 0 });
      return ev;
    }

    const [wi, li] = d.ra > d.rb ? [d.a, d.b] : [d.b, d.a];
    const w = this.players[wi], l = this.players[li];
    const wSum = Math.max(d.ra, d.rb), lSum = Math.min(d.ra, d.rb);
    w.stats.duelsWon++;
    l.stats.duelsLost++;
    ev.push({ t: 'duelResult', winner: wi, loser: li, winSide: wi === d.a ? 0 : 1, mode: d.mode, wSum, lSum });
    this.phase = 'turn';
    const turnValues = d.values;
    this.duel = null;

    if (d.mode === 'home') {
      ev.push({ t: 'toStart', p: li, from: l.pos });
      l.pos = 0;
    } else if (d.mode === 'swing') {
      this.move(w, wSum, ev);
      if (this.checkWin(ev)) return ev;
      this.move(l, -lSum, ev);
    } else {
      l.frozen = Math.max(l.frozen, 1);
      l.frozenKind = l.frozenKind === 'stun' ? 'stun' : 'ice';
      ev.push({ t: 'freeze', p: li });
      this.move(w, wSum - lSum, ev);
    }
    if (this.checkWin(ev)) return ev;
    this.endTurn(turnValues, ev);
    return ev;
  }

  /**
   * Mueve `steps` casillas (negativo = atrás) y aplica escalera/serpiente/tubería/ranita/❓.
   * Con special=false sólo camina (lo usan los eventos de la casilla misteriosa).
   */
  move(p, steps, ev, special = true) {
    const total = this.total;
    const start = p.pos;
    const forward = steps >= 0;
    const target = start + steps;
    const path = [];

    if (forward) {
      if (target > total) {
        if (!this.options.bounce) {
          ev.push({ t: 'stuck', p: p.index, need: total - start });
          return false;
        }
        for (let i = start + 1; i <= total; i++) path.push(i);
        for (let i = total - 1; i >= total - (target - total); i--) path.push(i);
      } else {
        for (let i = start + 1; i <= target; i++) path.push(i);
      }
    } else {
      for (let i = start - 1; i >= Math.max(0, target); i--) path.push(i);
    }
    if (!path.length) return false;

    ev.push({ t: 'move', p: p.index, from: start, path, bounced: forward && target > total });
    p.pos = path[path.length - 1];
    if (p.pos === 0 || !special) return true;
    this.land(p, ev, true);
    return true;
  }

  /**
   * Aplica lo que haya en la casilla donde quedó p.
   * chain=false: sólo escaleras, serpientes y tuberías (al caer de la cuchara).
   * Después de MAX_CHAIN casillas especiales seguidas ya no se encadenan más (evita bucles).
   */
  land(p, ev, chain) {
    if (p.pos <= 0 || p.pos >= this.total) return;
    if (++this.chain > MAX_CHAIN) chain = false;
    const L = this.layout;
    const ladder = L.ladders[p.pos];
    const snake = L.snakes[p.pos];
    if (ladder != null) {
      p.stats.ladders++;
      ev.push({ t: 'ladder', p: p.index, from: p.pos, to: +ladder });
      p.pos = +ladder;
    } else if (snake != null) {
      p.stats.snakes++;
      ev.push({ t: 'snake', p: p.index, from: p.pos, to: +snake });
      p.pos = +snake;
    } else if (this.pipeSet.has(p.pos)) {
      const others = L.pipes.filter(c => c !== p.pos);
      if (others.length) {
        const to = others[this.rint(0, others.length - 1)];
        p.stats.pipes++;
        ev.push({ t: 'pipe', p: p.index, from: p.pos, to });
        p.pos = to;
      }
    } else if (chain && this.frogSet.has(p.pos)) {
      this.frog(p, ev, true);
    } else if (chain && this.spoonSet.has(p.pos)) {
      this.spoon(p, ev);
    } else if (chain && this.robotSet.has(p.pos)) {
      this.robot(p, ev);
    } else if (chain && this.cannonSet.has(p.pos)) {
      this.cannon(p, ev);
    } else if (chain && this.mysterySet.has(p.pos)) {
      this.mystery(p, ev);
    } else if (chain && p.pos < this.total - 1 && this.rng() < BOMB_CHANCE) {
      this.bomb(p, ev);   // casilla sin efecto… ¡pero había una bomba escondida!
    }
  }

  /* ---------- Cuchara 🥄 ---------- */
  /**
   * La cuchara lanza a p a cualquier casilla del tablero (nunca la meta ni la misma casilla).
   * Al caer se aplican escaleras, serpientes y tuberías (no otra cuchara, ranita ni ❓).
   */
  spoon(p, ev) {
    const at = p.pos;
    let to = this.rint(1, this.total - 2);   // 1 .. total-1 sin repetir la casilla actual
    if (to >= at) to++;
    p.stats.spoons++;
    ev.push({ t: 'spoon', p: p.index, at, to });
    p.pos = to;
    this.land(p, ev, false);
  }

  /* ---------- Ranita 🐸 ---------- */
  rowCol(n) {
    const cols = this.layout.cols;
    const row = Math.floor((n - 1) / cols);
    let col = (n - 1) % cols;
    if (row % 2 === 1) col = cols - 1 - col;
    return { row, col };
  }

  cellAt(row, col) {
    const cols = this.layout.cols;
    return row * cols + (row % 2 === 1 ? cols - 1 - col : col) + 1;
  }

  /**
   * Brinco de ranita: una ruleta elige la dirección (8 posibles) y cuántas casillas (1 a 6).
   * Brinca de una en una; si topa con la orilla del tablero rebota (como al pasarse de la meta).
   * special=true (casilla de ranita): al caer aplica escalera/serpiente/tubería.
   */
  frog(p, ev, special) {
    const dirIdx = this.rint(0, FROG_DIRS.length - 1);
    const jumps = this.rint(1, FROG_MAX_JUMPS);
    const { path, bounces } = frogPath(this.layout, p.pos, dirIdx, jumps);
    p.stats.frogs++;
    ev.push({ t: 'frog', p: p.index, at: p.pos, dir: dirIdx, jumps, path, bounces, special });
    p.pos = path[path.length - 1];
    // donde cae la ranita se activa lo que haya: escalera, serpiente, tubería, otra ranita, cuchara, ❓…
    this.land(p, ev, true);
  }

  /* ---------- Ranita robot 🤖 ---------- */
  /** Cae en ranita robot: si es su turno, se pausa para que elija; si no, brinca sola al mejor lugar. */
  robot(p, ev) {
    if (this.canPause && p.index === this.current && !this.robotPending) {
      this.robotPending = { p: p.index, at: p.pos };
      ev.push({ t: 'robotStart', p: p.index, at: p.pos });
      return;
    }
    const best = this.bestRobot(p);
    this.robotJump(p, best.dir, best.jumps, ev, true);
  }

  awaitRobot(ev) {
    this.phase = 'robot';
    ev.push({ t: 'await', p: this.robotPending.p, ctx: 'robot', at: this.robotPending.at });
    return ev;
  }

  /** El jugador eligió dirección y brincos (sin elección válida, la elige el robot). */
  robotChoose(pi, choice) {
    const ev = [];
    const p = this.players[pi];
    let dir = choice?.dir, jumps = choice?.jumps, auto = false;
    const valid = Number.isInteger(dir) && dir >= 0 && dir < FROG_DIRS.length
      && Number.isInteger(jumps) && jumps >= 1 && jumps <= FROG_MAX_JUMPS;
    if (!valid) {
      ({ dir, jumps } = this.bestRobot(p));
      auto = true;
    }
    this.robotPending = null;
    this.phase = 'turn';
    this.canPause = true;               // puede caer en otra ranita robot y volver a elegir
    this.robotJump(p, dir, jumps, ev, auto);
    this.canPause = false;
    if (this.robotPending) return this.awaitRobot(ev);
    return this.afterMove(pi, ev);
  }

  robotJump(p, dir, jumps, ev, auto) {
    const { path, bounces } = frogPath(this.layout, p.pos, dir, jumps);
    p.stats.robots++;
    ev.push({ t: 'frog', robot: true, auto, p: p.index, at: p.pos, dir, jumps, path, bounces, special: true });
    p.pos = path[path.length - 1];
    this.land(p, ev, true);
  }

  /** El mejor brinco: el que deja más adelante (contando escaleras y serpientes). */
  bestRobot(p) {
    const L = this.layout;
    let best = null;
    for (let dir = 0; dir < FROG_DIRS.length; dir++) {
      for (let jumps = 1; jumps <= FROG_MAX_JUMPS; jumps++) {
        const { path } = frogPath(L, p.pos, dir, jumps);
        const c = path[path.length - 1];
        const score = c === this.total ? 1e6 : +(L.ladders[c] ?? L.snakes[c] ?? c) + this.rng() * 0.5;
        if (!best || score > best.score) best = { dir, jumps, score };
      }
    }
    return best;
  }

  /** Deja aturdido a q por `turns` turnos (no se puede mover). */
  stun(q, turns) {
    q.frozen = Math.max(q.frozen, turns);
    q.frozenKind = 'stun';
  }

  /* ---------- Bomba escondida 💣 ---------- */
  bomb(p, ev) {
    const dir = this.rint(0, FROG_DIRS.length - 1);
    const jumps = this.rint(1, BOMB_MAX_JUMPS);
    const turns = this.rint(BOMB_STUN[0], BOMB_STUN[1]);
    const { path, bounces } = frogPath(this.layout, p.pos, dir, jumps);
    this.stun(p, turns);
    p.stats.bombs = (p.stats.bombs || 0) + 1;
    this.mysteryHit = true;   // después de la explosión no hay duelo
    ev.push({ t: 'bomb', p: p.index, at: p.pos, dir, jumps, path, bounces, turns });
    p.pos = path[path.length - 1];
    this.land(p, ev, true);
  }

  /* ---------- Cañón 💣 ---------- */
  cannon(p, ev) {
    const at = p.pos;
    const others = this.players.filter(o => o !== p && o.pos > 0 && o.pos < this.total);
    const modes = others.length ? ['launch', 'ball', 'shoot'] : ['ball'];   // sin rivales, sólo la bala que rebota
    const mode = modes[this.rint(0, modes.length - 1)];
    p.stats.cannons++;

    if (mode === 'shoot') {
      const t = others[this.rint(0, others.length - 1)];
      this.stun(t, CANNON_FREEZE);
      ev.push({ t: 'cannon', p: p.index, at, mode, target: t.index, to: t.pos, hit: [t.index], turns: CANNON_FREEZE });
      return;
    }

    if (mode === 'launch') {
      const t = others[this.rint(0, others.length - 1)];
      ev.push({ t: 'cannon', p: p.index, at, mode, target: t.index, to: t.pos });
      p.pos = t.pos;
      if (this.canPause) this.forceDuel = true;   // al terminar el movimiento se arma el duelo
      return;
    }

    // bala: 4 rebotes al azar y el último, muchas veces, hacia un jugador
    const bounces = [];
    for (let k = 0; k < CANNON_BOUNCES - 1; k++) bounces.push(this.rint(1, this.total - 1));
    const last = others.length && this.rng() < CANNON_AIM
      ? others[this.rint(0, others.length - 1)].pos
      : this.rint(1, this.total - 1);
    bounces.push(last);
    const hit = this.players.filter(o => o !== p && o.pos === last).map(o => o.index);
    hit.forEach(i => this.stun(this.players[i], CANNON_FREEZE));
    ev.push({ t: 'cannon', p: p.index, at, mode, bounces, hit, turns: CANNON_FREEZE });
  }

  /** Casilla misteriosa ❓: ruleta de eventos. No activa escaleras, serpientes, tuberías ni duelos. */
  mystery(p, ev) {
    this.mysteryHit = true;
    const keys = Object.keys(MYSTERY_EVENTS);
    const key = keys[this.rint(0, keys.length - 1)];
    const players = this.players;
    const e = { t: 'mystery', p: p.index, at: p.pos, key, moves: [] };
    const target = new Map();   // índice -> nueva casilla

    if (key === 'shuffle') {
      const pos = players.map(x => x.pos);
      let perm = pos, tries = 0;
      do {
        perm = [...pos];
        for (let i = perm.length - 1; i > 0; i--) {
          const j = this.rint(0, i);
          [perm[i], perm[j]] = [perm[j], perm[i]];
        }
      } while (perm.every((v, i) => v === pos[i]) && tries++ < 20);
      players.forEach((x, i) => target.set(i, perm[i]));
    } else if (key === 'swap') {
      let a, b, tries = 0;
      do {
        a = this.rint(0, players.length - 1);
        b = this.rint(0, players.length - 1);
      } while ((a === b || players[a].pos === players[b].pos) && tries++ < 30);
      if (a === b) b = (a + 1) % players.length;
      e.pair = [a, b];
      target.set(a, players[b].pos);
      target.set(b, players[a].pos);
    } else if (key === 'swapMe') {
      const others = players.filter(o => o !== p);
      const t = others[this.rint(0, others.length - 1)];
      e.target = t.index;
      target.set(p.index, t.pos);
      target.set(t.index, p.pos);
    } else if (key === 'allTo') {
      e.zone = this.rint(0, 2);
      e.cell = [0, Math.round(this.total / 2), this.total - 10][e.zone];
      players.forEach((x, i) => target.set(i, e.cell));
    } else if (key === 'frog') {
      p.stats.mysteries = (p.stats.mysteries || 0) + 1;
      ev.push(e);
      this.frog(p, ev, false);
      return;
    } else if (key === 'forward' || key === 'back') {
      const t = players[this.rint(0, players.length - 1)];
      e.target = t.index;
      e.roll = this.rint(1, 6);
      p.stats.mysteries = (p.stats.mysteries || 0) + 1;
      ev.push(e);
      this.move(t, key === 'forward' ? e.roll : -e.roll, ev, false);
      return;
    } else {
      // rocket: justo detrás del líder (o +10 si ya eres el líder)
      const leader = players.filter(o => o !== p).reduce((m, o) => (o.pos > m.pos ? o : m));
      const to = leader.pos > p.pos + 1 ? leader.pos - 1 : Math.min(this.total - 1, p.pos + 10);
      target.set(p.index, to);
    }

    for (const [i, to] of target) {
      if (players[i].pos !== to) e.moves.push({ p: i, from: players[i].pos, to });
    }
    e.moves.forEach(m => { players[m.p].pos = m.to; });
    p.stats.mysteries = (p.stats.mysteries || 0) + 1;
    ev.push(e);
  }

  checkWin(ev) {
    const w = this.players.find(p => p.pos === this.total);
    if (!w) return false;
    this.phase = 'over';
    this.winner = w.index;
    ev.push({ t: 'win', p: w.index, stats: { ...w.stats } });
    return true;
  }

  endTurn(values, ev) {
    const n = this.players.length;
    const p = this.players[this.current];
    const extra = this.options.sixExtra && !p.frozen &&
      (values.length === 1 ? values[0] === 6 : values.every(v => v === values[0]));
    if (extra) ev.push({ t: 'extra', p: this.current, multi: values.length > 1 });
    else this.current = this.nextOf(this.current);

    // saltar a los congelados / aturdidos
    let guard = 0;
    while (this.players[this.current].frozen > 0 && guard++ < n * 6) {
      const q = this.players[this.current];
      q.frozen--;
      ev.push({ t: 'frozenSkip', p: this.current, unfreeze: q.frozen === 0, kind: q.frozenKind || 'ice', left: q.frozen });
      if (q.frozen === 0) q.frozenKind = null;
      this.current = this.nextOf(this.current);
    }
    ev.push({ t: 'turn', p: this.current });
  }
}
