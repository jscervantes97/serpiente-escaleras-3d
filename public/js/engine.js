// Motor de reglas puro (sin Three.js ni DOM): se usa igual en el navegador (modo local)
// y en el servidor (modo en línea). Cada acción devuelve una lista de eventos que el
// cliente anima con el Presenter.
import {
  DUEL_MODES, MYSTERY_EVENTS, FROG_DIRS, FROG_MAX_JUMPS,
  CANNON_BOUNCES, CANNON_FREEZE, CANNON_AIM, BOMB_CHANCE, BOMB_MAX_JUMPS, BOMB_STUN,
  BOMB_WIRES, CANNON_CHOOSE, CANNON_DODGE, ROCKET_AREA, ROCKET_STUN, BAT_BACK, BAT_STUN, BAT_RESIST,
  ROCKET_MODES, ROCKET_COUNTRIES, ROCKET_GUIDED, ROCKET_OOPS, LUCKY_CHANCE,
  boardGrid,
} from './config.js';

const MAX_CHAIN = 6;   // máximo de casillas especiales encadenadas en una misma jugada

/**
 * Camino de un brinco de ranita: desde `pos`, `jumps` casillas en la dirección `dirIdx`
 * (rebota en las orillas). Función pura: la usan el motor y la vista previa de la ranita robot.
 * La meta cuenta como pared: ningún brinco (ranita, ranita robot, bomba) cae en ella ni la cruza;
 * a la meta sólo se llega con el dado.
 */
export function frogPath(layout, pos, dirIdx, jumps) {
  const G = boardGrid(layout.total, layout.shape, layout.seed, layout.path);
  const at = (x, y) => { const c = G.at(x, y); return c === layout.total ? null : c; };
  let cell = pos;
  let { dr, dc } = FROG_DIRS[dirIdx];
  const path = [], bounces = [];
  for (let k = 0; k < jumps; k++) {
    const [x, y] = G.xy[cell];
    let next = at(x + dc, y + dr);
    if (next == null) {
      // topó con la orilla (o con la meta): rebota (cambia de sentido de lado, de fondo o ambos)
      // (en la punta del triángulo, si no hay ninguna, se baja o se va de lado)
      for (const [a, b] of [[-dc, dr], [dc, -dr], [-dc, -dr], [dc, -1], [-dc, -1], [0, -1], [1, 0], [-1, 0], [0, 1]]) {
        if (!a && !b) continue;
        next = at(x + a, y + b);
        if (next != null) { dc = a; dr = b; break; }
      }
      if (next == null) break;   // sin salida (no debería pasar)
      bounces.push(k);
    }
    cell = next;
    path.push(cell);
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
  { t:'noDuel', p, frozen, kind, cell }        no hay duelo porque alguien está aturdido o congelado
  { t:'duelTie' }
  { t:'duelResult', winner, loser, winSide, mode, wSum, lSum }
  { t:'toStart', p, from }                     el perdedor vuela a la salida
  { t:'freeze', p }
  { t:'frozenSkip', p, unfreeze, kind:'ice'|'stun' }   pierde el turno (congelado en duelo o aturdido)
  { t:'cannon', p, at, mode:'shoot', target, hit:[target], turns }   bala directa a un jugador al azar
  { t:'bomb', p, at, dir, jumps, path, bounces, turns }   bomba escondida: lo lanza y queda aturdido
  { t:'extra', p, multi, lucky? }              lucky: el tiro extra es por el día de suerte
  { t:'lucky', p, cell }                       🍀 día de suerte (0.01%): tira un dado más al terminar el turno
  { t:'win', p, stats }
  { t:'mystery', p, cell, key, moves:[{p, from, to}], blocked:[p], target?, pair?, zone?, cell?, roll? }
                                               blocked: aturdidos/congelados a los que no se pudo mover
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
    this.rocketSet = new Set(layout.rockets || []);
    this.hookSet = new Set(layout.hooks || []);
    this.pending = null;        // { kind: 'wires' | 'aim', p, … } mientras el jugador corta cables o apunta
    this.robotPending = null;   // { p, at } mientras el jugador elige el brinco de la ranita robot
    this.canPause = false;      // sólo durante el movimiento del turno se puede pausar para elegir
    this.spoonSet = new Set(layout.spoons || []);
    this.options = { bounce: true, sixExtra: true, duels: true, duelMode: 'random', dice: 1, ...options };
    this.rng = rng;
    this.players = players.map((p, i) => ({
      id: p.id ?? null, name: p.name, color: p.color, cpu: !!p.cpu,
      index: i, pos: 0, frozen: 0, frozenKind: null,
      stats: { rolls: 0, ladders: 0, snakes: 0, pipes: 0, frogs: 0, spoons: 0, robots: 0, cannons: 0, rockets: 0, hooks: 0, bats: 0, bombs: 0, defused: 0, duelsWon: 0, duelsLost: 0 },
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
    if (this.phase === 'wires' || this.phase === 'aim' || this.phase === 'hook') return this.pending.p;
    return null;
  }

  /** Lo que se puede contar de la pausa actual (sin revelar cuáles cables son los buenos). */
  pendingView() {
    const q = this.pending;
    if (!q) return null;
    if (q.kind === 'wires') return { kind: q.kind, p: q.p, at: q.at, wires: q.wires, need: q.need, cut: q.cut.map(c => ({ ...c })) };
    return { kind: q.kind, p: q.p, at: q.at, targets: [...q.targets], ...(q.effect ? { effect: q.effect } : {}) };
  }

  /** ¿Se puede detener aquí para que el jugador decida? (sólo en su propio movimiento) */
  canAsk(p) { return this.canPause && p.index === this.current && !this.robotPending && !this.pending; }

  awaitPending(ev) {
    this.phase = this.pending.kind;
    ev.push({ t: 'await', ctx: this.pending.kind, ...this.pendingView() });
    return ev;
  }

  /** Después de una pausa (o del movimiento): otra pausa, o lo que sigue del turno. */
  continueTurn(pi, ev) {
    if (this.robotPending) return this.awaitRobot(ev);
    if (this.pending) return this.awaitPending(ev);
    return this.afterMove(pi, ev);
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
    // la cuenta de casillas especiales encadenadas sigue a través de las pausas del mismo turno
    // (ranita robot, cables, cañón), así no se cicla si un brinco cae otra vez en lo mismo
    if (this.phase === 'turn' || this.phase === 'duel') this.chain = 0;
    if (this.phase === 'robot') return this.robotChoose(pi, choice);
    if (this.phase === 'wires') return this.wiresCut(pi, choice);
    if (this.phase === 'aim') return this.aimChoose(pi, choice);
    if (this.phase === 'hook') return this.hookChoose(pi, choice);
    return this.phase === 'turn' ? this.turnRoll(pi) : this.duelRoll(pi);
  }

  turnRoll(pi) {
    const ev = [];
    const p = this.players[pi];
    const values = this.rollDice();
    p.stats.rolls++;
    this.mysteryHit = false;
    this.forceDuel = false;
    this.lucky = false;
    ev.push({ t: 'dice', p: pi, values, ctx: 'move' });
    this.canPause = true;
    const moved = this.move(p, sum(values), ev);
    this.canPause = false;
    this.turnCtx = { values, moved };
    return this.continueTurn(pi, ev);
  }

  /** Lo que sigue después de mover en el turno: ¿ganó?, ¿duelo?, siguiente turno. */
  afterMove(pi, ev) {
    const p = this.players[pi];
    const { values, moved } = this.turnCtx;
    if (this.checkWin(ev)) return ev;

    // 🍀 día de suerte: al quedar en una casilla (sin estar aturdido), 0.01% de tirar un dado más
    const luck = this.options.luckyChance ?? LUCKY_CHANCE;
    if (moved && !(p.frozen > 0) && p.pos > 0 && p.pos < this.total && this.rng() < luck) {
      this.lucky = true;
      ev.push({ t: 'lucky', p: pi, cell: p.pos });
    }

    const duels = this.options.duels || this.forceDuel;   // el cañón arma el duelo aunque estén apagados
    if (moved && !this.mysteryHit && duels && p.pos > 0 && p.pos < this.total) {
      const here = this.players.filter(o => o !== p && o.pos === p.pos);
      // con alguien aturdido (o congelado) no hay duelo
      const rivals = p.frozen > 0 ? [] : here.filter(o => !(o.frozen > 0));
      if (here.length && !rivals.length) {
        const who = p.frozen > 0 ? p : here[0];
        ev.push({ t: 'noDuel', p: pi, frozen: who.index, kind: who.frozenKind || 'stun', cell: p.pos });
      }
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
    // aturdido (o congelado) = quieto: sólo le afectan la serpiente, la tubería y la ranita normal;
    // lo demás (escalera, ❓, cohete, cadena, ranita robot, cuchara, cañón, bomba escondida) no hace nada
    if (p.frozen > 0 && snake == null && !this.pipeSet.has(p.pos) && !(chain && this.frogSet.has(p.pos))) {
      const kind = ladder != null ? 'ladder'
        : !chain ? null
        : this.spoonSet.has(p.pos) ? 'spoon' : this.robotSet.has(p.pos) ? 'robot'
        : this.cannonSet.has(p.pos) ? 'cannon' : this.rocketSet.has(p.pos) ? 'rocket'
        : this.hookSet.has(p.pos) ? 'hook' : this.mysterySet.has(p.pos) ? 'mystery' : null;
      if (kind) ev.push({ t: 'stunnedSkip', p: p.index, cell: p.pos, kind, frozenKind: p.frozenKind || 'stun' });
      return;
    }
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
    } else if (chain && this.rocketSet.has(p.pos)) {
      this.rocket(p, ev);
    } else if (chain && this.hookSet.has(p.pos)) {
      this.comeHere(p, ev);
    } else if (chain && this.mysterySet.has(p.pos)) {
      this.mystery(p, ev);
    } else if (chain && p.pos < this.total - 1 && this.rng() < BOMB_CHANCE) {
      this.bombFound(p, ev);   // casilla sin efecto… ¡pero había una bomba escondida!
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
    if (this.canAsk(p)) {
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
    return this.continueTurn(pi, ev);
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
        const score = +(L.ladders[c] ?? L.snakes[c] ?? c) + this.rng() * 0.5;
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
  /**
   * Aparece una bomba con 2 a 5 cables: hay que cortar los `need` cables buenos antes de tocar uno malo.
   * En su propio movimiento el jugador los corta uno por uno; si no (o la CPU), se cortan al azar.
   */
  bombFound(p, ev) {
    const wires = this.rint(BOMB_WIRES[0], BOMB_WIRES[1]);
    const need = this.rint(1, wires - 1);
    const idx = Array.from({ length: wires }, (_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) { const j = this.rint(0, i); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const state = { kind: 'wires', p: p.index, at: p.pos, wires, need, good: new Set(idx.slice(0, need)), cut: [] };
    this.mysteryHit = true;   // con bomba (explote o no) no hay duelo
    const ask = this.canAsk(p);
    ev.push({ t: 'bombFound', p: p.index, at: p.pos, wires, need, ask });
    if (ask) { this.pending = state; return; }
    while (this.cutWire(state, this.randomWire(state), ev, true) === 'more');
  }

  randomWire(state) {
    const left = [];
    for (let w = 0; w < state.wires; w++) if (!state.cut.some(c => c.wire === w)) left.push(w);
    return left[this.rint(0, left.length - 1)];
  }

  /** Corta un cable: 'more' (faltan buenos), 'boom' (era malo) o 'safe' (desactivada). */
  cutWire(state, wire, ev, auto) {
    const p = this.players[state.p];
    const ok = state.good.has(wire);
    state.cut.push({ wire, ok });
    const left = state.need - state.cut.filter(c => c.ok).length;
    ev.push({ t: 'wireCut', p: state.p, wire, ok, left, auto });
    if (ok && left > 0) return 'more';
    if (this.pending === state) this.pending = null;
    if (ok) {
      p.stats.defused++;
      ev.push({ t: 'bombDefused', p: state.p, at: state.at });
      return 'safe';
    }
    this.bomb(p, ev);
    return 'boom';
  }

  /** El jugador corta un cable (sin elección válida, se corta uno al azar). */
  wiresCut(pi, choice) {
    const ev = [];
    const state = this.pending;
    let wire = choice?.wire, auto = false;
    if (!Number.isInteger(wire) || wire < 0 || wire >= state.wires || state.cut.some(c => c.wire === wire)) {
      wire = this.randomWire(state);
      auto = true;
    }
    this.phase = 'turn';
    this.canPause = true;      // si explota puede caer en algo donde vuelva a elegir
    const r = this.cutWire(state, wire, ev, auto);
    this.canPause = false;
    if (r === 'more') return this.awaitPending(ev);
    return this.continueTurn(pi, ev);
  }

  /** ¡Explota! Sale volando de 1 a 3 casillas y queda aturdido de 2 a 4 turnos. */
  bomb(p, ev) {
    const dir = this.rint(0, FROG_DIRS.length - 1);
    const jumps = this.rint(1, BOMB_MAX_JUMPS);
    const turns = this.rint(BOMB_STUN[0], BOMB_STUN[1]);
    const { path, bounces } = frogPath(this.layout, p.pos, dir, jumps);
    // los que estaban en la misma casilla también salen volando (cada uno para su lado)
    const also = this.players.filter(o => o !== p && o.pos === p.pos && p.pos > 0).map(o => {
      const d = this.rint(0, FROG_DIRS.length - 1);
      const j = this.rint(1, BOMB_MAX_JUMPS);
      const t = this.rint(BOMB_STUN[0], BOMB_STUN[1]);
      const fp = frogPath(this.layout, o.pos, d, j);
      const to = fp.path.length ? fp.path[fp.path.length - 1] : o.pos;
      this.stun(o, t);
      o.pos = to;
      return { p: o.index, dir: d, jumps: j, to, turns: t };
    });
    this.stun(p, turns);
    p.stats.bombs++;
    this.mysteryHit = true;   // después de la explosión no hay duelo
    ev.push({ t: 'bomb', p: p.index, at: p.pos, dir, jumps, path, bounces, turns, also });
    p.pos = path[path.length - 1];
    this.land(p, ev, true);
    // los demás que salieron volando también caen en su casilla (aturdidos: sólo serpiente, tubería o ranita)
    also.forEach(a => this.land(this.players[a.p], ev, true));
    this.mysteryHit = true;
  }

  /* ---------- Cañón 💣 ---------- */
  cannon(p, ev) {
    const at = p.pos;
    const others = this.players.filter(o => o !== p && o.pos > 0 && o.pos < this.total);
    const modes = others.length ? ['launch', 'ball', 'shoot'] : ['ball'];   // sin rivales, sólo la bala que rebota
    p.stats.cannons++;

    // 55%: el jugador elige a quién dispararle (con la mira 🎯)
    if (others.length && this.rng() < CANNON_CHOOSE) {
      const targets = others.map(o => o.index);
      const ask = this.canAsk(p);
      ev.push({ t: 'cannon', p: p.index, at, mode: 'aim', targets, ask });
      if (ask) { this.pending = { kind: 'aim', p: p.index, at, targets }; return; }
      this.cannonShot(p, at, this.bestTarget(targets), ev, true);
      return;
    }
    const mode = modes[this.rint(0, modes.length - 1)];

    if (mode === 'shoot') {
      const t = others[this.rint(0, others.length - 1)];
      const dodged = this.dodges(t);
      if (!dodged) this.stun(t, CANNON_FREEZE);
      ev.push({ t: 'cannon', p: p.index, at, mode, target: t.index, to: t.pos, hit: dodged ? [] : [t.index], turns: CANNON_FREEZE, dodged });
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

  /** A quién le dispara la CPU: al que va más adelante (empates al azar). */
  bestTarget(targets) {
    const top = Math.max(...targets.map(i => this.players[i].pos));
    const best = targets.filter(i => this.players[i].pos === top);
    return best[this.rint(0, best.length - 1)];
  }

  cannonShot(p, at, ti, ev, auto) {
    const t = this.players[ti];
    const dodged = this.dodges(t);
    if (!dodged) this.stun(t, CANNON_FREEZE);
    ev.push({ t: 'cannonShot', p: p.index, at, target: ti, to: t.pos, hit: dodged ? [] : [ti], turns: CANNON_FREEZE, auto, dodged });
  }

  /** ¿Esquiva la bala directa? 10%, y sólo si no está aturdido (ni congelado). */
  dodges(t) {
    if (t.frozen > 0) return false;
    if (this.rng() >= CANNON_DODGE) return false;
    t.stats.dodges = (t.stats.dodges || 0) + 1;
    return true;
  }

  /** El jugador eligió a quién dispararle (sin elección válida, al que va más adelante). */
  aimChoose(pi, choice) {
    const ev = [];
    const state = this.pending;
    let ti = choice?.target, auto = false;
    if (!state.targets.includes(ti)) { ti = this.bestTarget(state.targets); auto = true; }
    this.pending = null;
    this.phase = 'turn';
    this.cannonShot(this.players[pi], state.at, ti, ev, auto);
    return this.continueTurn(pi, ev);
  }

  /* ---------- ¡Ven aquí! ⛓️ / ¡Batazo! 🏏 ---------- */
  /**
   * Una cadena agarra a otro jugador (tú eliges o al azar) y lo trae a tu casilla, aunque esté aturdido.
   * Una ruleta 50/50 decide qué pasa después:
   *  - pull ⛓️: se queda contigo y, si ninguno está aturdido, hay duelo (aunque los duelos estén apagados).
   *  - bat 🏏: le das un batazo y sale volando para atrás, de 10 a 20 casillas antes de tu casilla
   *    (o de la suya, si ya iba más atrás: el batazo nunca le ayuda). Sin duelo.
   */
  comeHere(p, ev) {
    const targets = this.players.filter(o => o !== p && o.pos !== p.pos && o.pos < this.total).map(o => o.index);
    p.stats.hooks++;
    if (!targets.length) {
      ev.push({ t: 'hookStart', p: p.index, at: p.pos, mode: 'none', effect: 'none', targets, ask: false });
      return;
    }
    const effect = this.rng() < 0.5 ? 'pull' : 'bat';
    const mode = this.rng() < 0.5 ? 'pick' : 'random';
    const ask = mode === 'pick' && this.canAsk(p);
    ev.push({ t: 'hookStart', p: p.index, at: p.pos, mode, effect, targets, ask });
    if (ask) { this.pending = { kind: 'hook', p: p.index, at: p.pos, targets, effect }; return; }
    const ti = mode === 'pick' ? this.bestTarget(targets) : targets[this.rint(0, targets.length - 1)];
    this.hookPull(p, ti, ev, true, effect);
  }

  hookPull(p, ti, ev, auto, effect = 'pull') {
    const t = this.players[ti];
    const from = t.pos;
    t.pos = p.pos;
    if (effect === 'bat') {
      const back = this.rint(BAT_BACK[0], BAT_BACK[1]);
      const to = Math.max(0, Math.min(p.pos, from) - back);
      t.pos = to;
      p.stats.bats++;
      // 10%: lo resiste como todo un campeón; si no, queda aturdido de 1 a 3 turnos
      const resisted = this.rng() < BAT_RESIST;
      const turns = resisted ? 0 : this.rint(BAT_STUN[0], BAT_STUN[1]);
      if (!resisted) this.stun(t, turns);
      ev.push({ t: 'hook', effect: 'bat', p: p.index, at: p.pos, target: ti, from, to: p.pos, batTo: to,
        back: Math.min(p.pos, from) - to, turns, resisted, auto });
      // donde cae se activa la casilla (aturdido: sólo serpiente, tubería o ranita)
      this.land(t, ev, true);
      this.mysteryHit = true;   // salió volando: no hay duelo
      this.forceDuel = false;
      return;
    }
    ev.push({ t: 'hook', effect: 'pull', p: p.index, at: p.pos, target: ti, from, to: p.pos, auto });
    // al quedar juntos: duelo (si alguno está aturdido, afterMove avisa que no hay)
    this.mysteryHit = false;
    this.forceDuel = true;
  }

  /** El jugador eligió a quién traerse (sin elección válida, al que va más adelante). */
  hookChoose(pi, choice) {
    const ev = [];
    const state = this.pending;
    let ti = choice?.target, auto = false;
    if (!state.targets.includes(ti)) { ti = this.bestTarget(state.targets); auto = true; }
    this.pending = null;
    this.phase = 'turn';
    this.hookPull(this.players[pi], ti, ev, auto, state.effect);
    return this.continueTurn(pi, ev);
  }

  /* ---------- Cohete 🚀 ---------- */
  /**
   * El cohete cae en cualquier parte del tablero y explota en una zona de 2×2 a 5×5 casillas:
   * cada jugador que esté ahí (incluso quien lo lanzó) queda aturdido de 1 a 5 turnos, al azar.
   */
  /**
   * Una ruleta elige el lanzamiento:
   *  - random 🎲: otra ruleta de países decide 1, 2 o 3 misiles a cualquier parte.
   *  - guided 🎯: de 1 a 3 misiles, cada uno a la casilla de un jugador distinto (puede ser el que lanzó).
   *  - oops 😬: ¡UPS!, de 4 a 6 misiles a cualquier parte.
   * Cada misil cae en una zona de 2×2 a 5×5; cada jugador alcanzado queda aturdido de 1 a 5 turnos.
   */
  rocket(p, ev) {
    const G = boardGrid(this.total, this.layout.shape, this.layout.seed, this.layout.path);
    const zoneCells = (size, x0, y0) => {
      const cells = [];
      for (let n = 1; n < this.total; n++) {
        const [x, y] = G.xy[n];
        if (x >= x0 - 0.5 && x < x0 + size - 0.5 && y >= y0 && y < y0 + size) cells.push(n);
      }
      return cells;
    };
    const randomZone = () => {
      let z = null;
      for (let tries = 0; tries < 30 && !z?.cells.length; tries++) {
        const size = Math.min(this.rint(ROCKET_AREA[0], ROCKET_AREA[1]), G.cols, G.rows);
        const x0 = this.rint(0, G.cols - size);
        const y0 = this.rint(0, G.rows - size);
        z = { size, x0, y0, cells: zoneCells(size, x0, y0) };
      }
      return z;
    };
    const aimedZone = q => {
      const [x, y] = G.xy[q.pos];
      const size = Math.min(this.rint(ROCKET_AREA[0], ROCKET_AREA[1]), G.cols, G.rows);
      // la zona siempre incluye la casilla del jugador (no siempre centrada)
      const cx = Math.round(x), cy = Math.round(y);
      const x0 = Math.max(0, Math.min(G.cols - size, cx - this.rint(0, size - 1)));
      const y0 = Math.max(0, Math.min(G.rows - size, cy - this.rint(0, size - 1)));
      const cells = zoneCells(size, x0, y0);
      if (!cells.includes(q.pos)) cells.push(q.pos);
      return { size, x0, y0, cells, target: q.index };
    };

    // ruleta del tipo de lanzamiento
    const keys = Object.keys(ROCKET_MODES);
    let r = this.rng() * keys.reduce((a, k) => a + ROCKET_MODES[k].weight, 0);
    let mode = keys[keys.length - 1];
    for (const k of keys) { r -= ROCKET_MODES[k].weight; if (r < 0) { mode = k; break; } }

    const zones = [];
    let country = null;
    if (mode === 'guided') {
      const pool = this.players.filter(o => o.pos > 0 && o.pos < this.total);
      const n = Math.min(this.rint(ROCKET_GUIDED[0], ROCKET_GUIDED[1]), pool.length);
      for (let i = 0; i < n; i++) zones.push(aimedZone(pool.splice(this.rint(0, pool.length - 1), 1)[0]));
      if (!zones.length) zones.push(randomZone());   // todos en la salida: cae donde sea
    } else {
      let n;
      if (mode === 'random') {
        country = this.rint(0, ROCKET_COUNTRIES.length - 1);
        n = ROCKET_COUNTRIES[country].count;
      } else {
        n = this.rint(ROCKET_OOPS[0], ROCKET_OOPS[1]);
      }
      for (let i = 0; i < n; i++) zones.push(randomZone());
    }

    const inside = new Set(zones.flatMap(z => z.cells));
    const hits = this.players.filter(o => inside.has(o.pos)).map(o => {
      const turns = this.rint(ROCKET_STUN[0], ROCKET_STUN[1]);
      this.stun(o, turns);
      return { p: o.index, turns };
    });
    p.stats.rockets++;
    this.mysteryHit = true;   // después del cohete no hay duelo
    const z0 = zones[0];
    ev.push({ t: 'rocket', p: p.index, at: p.pos, mode, country, zones, hits,
      size: z0.size, x0: z0.x0, y0: z0.y0, cells: z0.cells });
  }

  /** Casilla misteriosa ❓: ruleta de eventos. No activa escaleras, serpientes, tuberías ni duelos. */
  mystery(p, ev) {
    this.mysteryHit = true;
    const keys = Object.keys(MYSTERY_EVENTS);
    const key = keys[this.rint(0, keys.length - 1)];
    const players = this.players;
    const e = { t: 'mystery', p: p.index, at: p.pos, key, moves: [], blocked: [] };
    const target = new Map();   // índice -> nueva casilla
    const stuck = x => x.frozen > 0;   // aturdido o congelado: no se le puede mover

    if (key === 'shuffle') {
      // sólo se revuelven los que se pueden mover
      const free = players.filter(x => !stuck(x));
      const pos = free.map(x => x.pos);
      let perm = pos, tries = 0;
      do {
        perm = [...pos];
        for (let i = perm.length - 1; i > 0; i--) {
          const j = this.rint(0, i);
          [perm[i], perm[j]] = [perm[j], perm[i]];
        }
      } while (perm.length > 1 && perm.every((v, i) => v === pos[i]) && tries++ < 20);
      free.forEach((x, k) => target.set(x.index, perm[k]));
      e.blocked = players.filter(stuck).map(x => x.index);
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
    } else if (key === 'comeHere') {
      p.stats.mysteries = (p.stats.mysteries || 0) + 1;
      ev.push(e);
      this.comeHere(p, ev);
      return;
    } else if (key === 'forward' || key === 'back') {
      const t = players[this.rint(0, players.length - 1)];
      e.target = t.index;
      e.roll = this.rint(1, 6);
      p.stats.mysteries = (p.stats.mysteries || 0) + 1;
      ev.push(e);
      if (stuck(t)) { e.blocked = [t.index]; return; }   // aturdido: no se mueve
      this.move(t, key === 'forward' ? e.roll : -e.roll, ev, false);
      return;
    } else {
      // rocket: justo detrás del líder (o +10 si ya eres el líder)
      const leader = players.filter(o => o !== p).reduce((m, o) => (o.pos > m.pos ? o : m));
      const to = leader.pos > p.pos + 1 ? leader.pos - 1 : Math.min(this.total - 1, p.pos + 10);
      target.set(p.index, to);
    }

    if (key !== 'shuffle') {
      // si alguno de los que se moverían está aturdido, no se mueve (y en un intercambio, ninguno de los dos)
      const blocked = [...target.keys()].filter(i => stuck(players[i]) && players[i].pos !== target.get(i));
      e.blocked = blocked;
      if (blocked.length && (key === 'swap' || key === 'swapMe')) target.clear();
      blocked.forEach(i => target.delete(i));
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
    const lucky = !!this.lucky && !p.frozen;
    this.lucky = false;
    const extra = lucky || (this.options.sixExtra && !p.frozen &&
      (values.length === 1 ? values[0] === 6 : values.every(v => v === values[0])));
    if (extra) ev.push({ t: 'extra', p: this.current, multi: values.length > 1, ...(lucky ? { lucky: true } : {}) });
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
