// Motor de reglas puro (sin Three.js ni DOM): se usa igual en el navegador (modo local)
// y en el servidor (modo en línea). Cada acción devuelve una lista de eventos que el
// cliente anima con el Presenter.
import { DUEL_MODES, MYSTERY_EVENTS } from './config.js';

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
  { t:'frozenSkip', p, unfreeze }
  { t:'extra', p, multi }
  { t:'win', p, stats }
  { t:'mystery', p, cell, key, moves:[{p, from, to}], target?, pair?, zone?, cell? }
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
    this.options = { bounce: true, sixExtra: true, duels: true, duelMode: 'random', dice: 1, ...options };
    this.rng = rng;
    this.players = players.map((p, i) => ({
      id: p.id ?? null, name: p.name, color: p.color, cpu: !!p.cpu,
      index: i, pos: 0, frozen: 0,
      stats: { rolls: 0, ladders: 0, snakes: 0, pipes: 0, duelsWon: 0, duelsLost: 0 },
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

  /** El jugador `pi` tira. Devuelve eventos, o null si no le toca. */
  act(pi) {
    if (this.phase === 'over' || pi !== this.actor) return null;
    return this.phase === 'turn' ? this.turnRoll(pi) : this.duelRoll(pi);
  }

  turnRoll(pi) {
    const ev = [];
    const p = this.players[pi];
    const values = this.rollDice();
    p.stats.rolls++;
    this.mysteryHit = false;
    ev.push({ t: 'dice', p: pi, values, ctx: 'move' });
    const moved = this.move(p, sum(values), ev);
    if (this.checkWin(ev)) return ev;

    if (moved && !this.mysteryHit && this.options.duels && p.pos > 0 && p.pos < this.total) {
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
      l.frozen = 1;
      ev.push({ t: 'freeze', p: li });
      this.move(w, wSum - lSum, ev);
    }
    if (this.checkWin(ev)) return ev;
    this.endTurn(turnValues, ev);
    return ev;
  }

  /** Mueve `steps` casillas (negativo = atrás) y aplica escalera/serpiente/tubería. */
  move(p, steps, ev) {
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
    if (p.pos === 0) return true;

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
    } else if (this.mysterySet.has(p.pos)) {
      this.mystery(p, ev);
    }
    return true;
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

    // saltar a los congelados
    let guard = 0;
    while (this.players[this.current].frozen > 0 && guard++ < n * 2) {
      const q = this.players[this.current];
      q.frozen--;
      ev.push({ t: 'frozenSkip', p: this.current, unfreeze: q.frozen === 0 });
      this.current = this.nextOf(this.current);
    }
    ev.push({ t: 'turn', p: this.current });
  }
}
