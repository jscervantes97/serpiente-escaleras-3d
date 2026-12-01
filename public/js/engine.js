// Motor de reglas puro (sin Three.js ni DOM): se usa igual en el navegador (modo local)
// y en el servidor (modo en línea). Cada acción devuelve una lista de eventos que el
// cliente anima con el Presenter.
import { DUEL_MODES } from './config.js';

const sum = a => a.reduce((x, y) => x + y, 0);

/*
  Eventos:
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
    this.options = { bounce: true, sixExtra: true, duels: true, duelMode: 'random', dice: 1, ...options };
    this.rng = rng;
    this.players = players.map((p, i) => ({
      id: p.id ?? null, name: p.name, color: p.color, cpu: !!p.cpu,
      index: i, pos: 0, frozen: 0,
      stats: { rolls: 0, ladders: 0, snakes: 0, pipes: 0, duelsWon: 0, duelsLost: 0 },
    }));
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

  start() { return [{ t: 'turn', p: this.current }]; }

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
    ev.push({ t: 'dice', p: pi, values, ctx: 'move' });
    const moved = this.move(p, sum(values), ev);
    if (this.checkWin(ev)) return ev;

    if (moved && this.options.duels && p.pos > 0 && p.pos < this.total) {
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
    }
    return true;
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
    else this.current = (this.current + 1) % n;

    // saltar a los congelados
    let guard = 0;
    while (this.players[this.current].frozen > 0 && guard++ < n * 2) {
      const q = this.players[this.current];
      q.frozen--;
      ev.push({ t: 'frozenSkip', p: this.current, unfreeze: q.frozen === 0 });
      this.current = (this.current + 1) % n;
    }
    ev.push({ t: 'turn', p: this.current });
  }
}
