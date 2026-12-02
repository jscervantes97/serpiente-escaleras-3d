// Presenter: anima en 3D los eventos que produce el motor (local o servidor).
import * as THREE from 'three';
import { slotOffset, startSlot } from './board.js';
import { Pawn } from './pawn.js';
import { sfx } from './audio.js';
import { wait, esc } from './utils.js';
import { DUEL_MODES, PLAYER_COLORS, MYSTERY_EVENTS, MYSTERY_ZONES, FROG_DIRS } from './config.js';

const sumOf = a => a.reduce((x, y) => x + y, 0);
const diceText = v => (v.length > 1 ? `${v.join(' + ')} = ${sumOf(v)}` : String(v[0]));

export class Presenter {
  constructor({ scene, dice, confetti, ui }) {
    this.scene = scene;
    this.dice = dice;
    this.confetti = confetti;
    this.ui = ui;
    this.board = null;
    this.players = [];
    this.focus = null;
    this.queue = Promise.resolve();
    this.pending = 0;
    this.token = 0;
    this.canAct = () => false;   // ¿el usuario de este dispositivo puede tirar por el jugador i?
    this.onWin = null;
  }

  get busy() { return this.pending > 0; }
  get total() { return this.board.total; }

  clear() {
    this.token++;
    this.players.forEach(p => this.scene.remove(p.pawn.group));
    this.players = [];
    this.confetti.clear();
    this.ui.duel.hide();
    this.ui.mystery.hide();
    this.ui.draw.hide();
    this.ui.frog.hide();
    this.ui.spoon.hide();
    this.focus = null;
  }

  /** players: [{ name, color (índice), cpu, id? }] */
  begin(board, players, options, canAct) {
    this.clear();
    this.board = board;
    this.options = options;
    this.canAct = canAct;
    this.dice.setCount(options.dice || 1);
    this.players = players.map((p, i) => ({
      ...p, index: i, color: PLAYER_COLORS[p.color], pos: 0, frozen: 0,
      pawn: new Pawn(this.scene, PLAYER_COLORS[p.color].hex, p.piece),
    }));
    this.layoutCell(0, true);
    this.ui.clearLog();
    const d = options.dice || 1;
    this.ui.log(`¡Comienza la partida! Llega primero a la casilla <b>${this.total}</b> · ${d} dado${d > 1 ? 's' : ''}.`);
    this.refresh();
  }

  refresh(current = this.current) { this.ui.renderPlayers(this.players, current, this.total); }

  /** Reanuda una partida en curso con el estado que manda el servidor (reconexión). */
  restore(snap) {
    this.players.forEach((p, i) => {
      p.pos = snap.positions[i];
      p.frozen = snap.frozen[i];
      p.away = snap.away[i];
      if (snap.left[i]) p.cpu = true;
      p.pawn.setFrozen(p.frozen > 0);
    });
    new Set(snap.positions).forEach(c => this.layoutCell(c, true));
    this.current = snap.current;
    if (snap.order) this.order = snap.order;
    const actor = this.players[snap.actor ?? snap.current];
    this.focus = actor.pawn.group;
    this.refresh();
    this.ui.log('🔄 Te reconectaste a la partida.');
    if (snap.phase === 'duel' && snap.duel) {
      const d = snap.duel;
      this.ui.duel.show(this.players[d.a], this.players[d.b]);
      this.ui.duel.showStake(d.mode);
      if (d.ra != null) this.ui.duel.setValue(0, d.ra);
      const side = d.ra == null ? 0 : 1;
      this.ui.duel.prompt(side, this.canAct(snap.actor), actor.cpu);
      this.ui.setTurn(this.players[snap.current], false);
    } else {
      this.ui.setTurn(actor, this.canAct(snap.actor));
    }
  }

  /** Un jugador se desconectó, quedó inactivo o volvió. */
  setPresence(i, away, reason) {
    const p = this.players[i];
    if (!p) return;
    p.away = away;
    const n = this.name(i);
    if (reason === 'disconnected') this.ui.log(`🔌 ${n} se desconectó; la CPU juega por él hasta que vuelva`);
    else if (reason === 'left') this.ui.log(`🚪 ${n} salió; la CPU juega por él`);
    else if (reason === 'idle') this.ui.log(`💤 ${n} está inactivo; la CPU juega por él`);
    else if (reason === 'back') this.ui.log(`👋 ${n} volvió a la partida`);
    this.refresh();
  }

  /** Encola eventos; la promesa se resuelve cuando terminan de animarse. */
  play(events) {
    this.pending++;
    const token = this.token;
    const run = this.queue.then(async () => {
      for (let i = 0; i < events.length; i++) {
        if (token !== this.token) return;
        await this.handle(events[i], events[i + 1]);
      }
    }).catch(err => console.error(err)).finally(() => { this.pending--; });
    this.queue = run;
    return run;
  }

  layoutCell(cell, instant = false, exclude = null) {
    const list = this.players.filter(p => p.pos === cell && p !== exclude);
    const base = this.board.cellPosition(cell);
    return Promise.all(list.map((p, i) => {
      const target = base.clone().add(cell === 0 ? startSlot(p.index) : slotOffset(i, list.length));
      if (instant) { p.pawn.position.copy(target); return Promise.resolve(); }
      return p.pawn.slideTo(target);
    }));
  }

  name(i) { return esc(this.players[i]?.name ?? ''); }
  dot(i) { return `<span style="color:${this.players[i]?.color.css ?? '#999'}">●</span>`; }

  async handle(e, next) {
    const p = e.p != null ? this.players[e.p] : null;
    switch (e.t) {
      case 'draw': {
        this.order = e.order;
        this.ui.log('🎲 Sorteo: todos tiran un dado para ver quién empieza');
        await this.ui.draw.play(this.players, e.rounds, e.order);
        this.ui.log(`🎲 Orden de turnos: ${e.order.map((i, k) => `${k + 1}° ${this.dot(i)} ${this.name(i)}`).join(' · ')}`);
        break;
      }
      case 'turn': {
        this.current = e.p;
        this.focus = p.pawn.group;
        this.refresh();
        this.dice.moveToZ(p.pawn.position.z);
        this.ui.setTurn(p, this.canAct(e.p));
        sfx.turn();
        break;
      }
      case 'dice': {
        if (e.ctx === 'duel') {
          this.focus = p.pawn.group;
          this.ui.duel.rolling(e.side);
          sfx.roll();
          await this.dice.roll(e.values);
          this.ui.duel.setValue(e.side, sumOf(e.values), e.values);
        } else {
          this.ui.setTurn(p, false);
          sfx.roll();
          await this.dice.roll(e.values);
          const txt = diceText(e.values);
          this.ui.log(`${this.dot(e.p)} <b>${this.name(e.p)}</b> sacó <b>${txt}</b>`);
          this.ui.toast(`🎲 ${txt}`);
          await wait(0.3);
        }
        break;
      }
      case 'stuck':
        this.ui.log(`⛔ ${this.name(e.p)} necesita exactamente ${e.need} para ganar`);
        this.ui.toast('¡Te pasaste!', `Necesitas ${e.need}`);
        sfx.bounce();
        await wait(0.6);
        break;
      case 'move': {
        await this.walk(p, e);
        const special = next && next.p === e.p && ['ladder', 'snake', 'pipe'].includes(next.t);
        if (!special) await this.layoutCell(p.pos);
        break;
      }
      case 'ladder': {
        const ladder = this.board.ladders[e.from];
        this.ui.toast('🪜 ¡Escalera!', `${e.from} → ${e.to}`);
        this.ui.log(`🪜 ${this.name(e.p)} sube de ${e.from} a <b>${e.to}</b>`);
        sfx.ladder();
        await Promise.all([
          this.board.highlight('ladder', e.from, true),
          p.pawn.hopTo(ladder.curve.getPointAt(0).add(new THREE.Vector3(0, 0.04, 0)), 0.18, 0.25),
        ]);
        await p.pawn.followCurve(ladder.curve, 0.5 + ladder.length * 0.13, { lift: 0.04 });
        this.board.highlight('ladder', e.from, false);
        await p.pawn.hopTo(this.board.cellPosition(e.to), 0.18, 0.2);
        p.pos = e.to;
        this.board.flashTile(e.to, 0x9cff9c);
        this.refresh();
        await this.layoutCell(p.pos);
        break;
      }
      case 'snake': {
        const snake = this.board.snakes[e.from];
        this.ui.toast('🐍 ¡Serpiente!', `${e.from} → ${e.to}`);
        this.ui.log(`🐍 ${this.name(e.p)} baja de ${e.from} a <b>${e.to}</b>`);
        sfx.snake();
        await Promise.all([
          this.board.highlight('snake', e.from, true),
          p.pawn.hopTo(snake.curve.getPointAt(0).add(new THREE.Vector3(0, 0.12, 0)), 0.2, 0.3),
        ]);
        await p.pawn.followCurve(snake.curve, 0.7 + snake.length * 0.14, { lift: 0.12, wobble: 0.25 });
        this.board.highlight('snake', e.from, false);
        await p.pawn.hopTo(this.board.cellPosition(e.to), 0.18, 0.2);
        p.pos = e.to;
        this.board.flashTile(e.to, 0xff8080);
        this.refresh();
        await this.layoutCell(p.pos);
        break;
      }
      case 'pipe': {
        const fwd = e.to > e.from;
        this.ui.toast('🟢 ¡Tubería!', `${e.from} → ${e.to} · ${fwd ? '¡Avanzas!' : '¡Retrocedes!'}`);
        this.ui.log(`🟢 ${this.name(e.p)} entra a la tubería ${e.from} y sale en <b>${e.to}</b> ${fwd ? '⬆️' : '⬇️'}`);
        sfx.pipe();
        this.focus = p.pawn.group;
        await p.pawn.sinkInto();
        const out = this.board.cellPosition(e.to);
        p.pawn.position.set(out.x, out.y - 0.85, out.z);
        await wait(0.7);
        sfx.pipeOut();
        await p.pawn.popOut(out);
        p.pos = e.to;
        this.board.flashTile(e.to, fwd ? 0x9cff9c : 0xff8080);
        this.refresh();
        await this.layoutCell(p.pos);
        break;
      }
      case 'duelStart': {
        const a = this.players[e.a], b = this.players[e.b];
        this.ui.log(`⚔️ ¡Duelo en la casilla ${e.cell}! ${this.name(e.a)} vs ${this.name(e.b)}`);
        sfx.duel();
        this.ui.duel.show(a, b);
        await this.ui.duel.spinStake(e.mode, e.spin);
        await wait(0.5);
        break;
      }
      case 'await':
        this.focus = p.pawn.group;
        this.ui.duel.prompt(e.side, this.canAct(e.p), p.cpu);
        break;
      case 'duelTie':
        this.ui.duel.tie();
        sfx.bounce();
        await wait(1.1);
        this.ui.duel.reset();
        break;
      case 'duelResult': {
        const W = this.name(e.winner), L = this.name(e.loser);
        const outcome = {
          home: `🏆 <b>${W}</b> se queda · 🏠 <b>${L}</b> vuelve a la salida`,
          swing: `🏆 <b>${W}</b> avanza ${e.wSum} · ⬇️ <b>${L}</b> retrocede ${e.lSum}`,
          freeze: `🏆 <b>${W}</b> avanza ${e.wSum - e.lSum} · ❄️ <b>${L}</b> queda congelado`,
        }[e.mode];
        this.ui.duel.result(e.winSide, outcome);
        sfx.clash();
        await wait(2.2);
        this.ui.duel.hide();
        this.ui.log(`⚔️ ${outcome}`);
        this.ui.toast(`${DUEL_MODES[e.mode].icon} ¡${W} gana el duelo!`, outcome.replace(/<\/?b>/g, ''));
        break;
      }
      case 'toStart':
        this.focus = p.pawn.group;
        p.pos = 0;
        sfx.fly();
        this.layoutCell(e.from);
        await p.pawn.flyTo(this.board.cellPosition(0).add(startSlot(p.index)));
        this.refresh();
        await wait(0.3);
        break;
      case 'freeze':
        p.frozen = 1;
        p.pawn.setFrozen(true);
        sfx.freeze();
        await wait(0.6);
        break;
      case 'frozenSkip':
        this.focus = p.pawn.group;
        this.ui.setTurn(p, false);
        this.ui.log(`❄️ ${this.name(e.p)} está congelado y pierde su turno`);
        this.ui.toast('❄️ ¡Congelado!', `${this.name(e.p)} pierde este turno`);
        sfx.freeze();
        await wait(1.6);
        if (e.unfreeze) { p.frozen = 0; p.pawn.setFrozen(false); }
        break;
      case 'extra':
        this.ui.log(`✨ ${this.name(e.p)} tira otra vez`);
        this.ui.toast('¡Turno extra!', e.multi ? 'Todos los dados iguales' : 'Sacaste 6');
        break;
      case 'left':
        p.cpu = true;
        this.ui.log(`🔌 ${this.name(e.p)} se desconectó; la CPU juega por él`);
        this.refresh();
        break;
      case 'mystery':
        await this.mystery(p, e);
        break;
      case 'frog':
        await this.frogJump(p, e, next);
        break;
      case 'spoon':
        await this.spoonLaunch(p, e, next);
        break;
      case 'win':
        await this.win(p, e.stats);
        break;
    }
  }

  /** Casilla misteriosa: ruleta de eventos y luego mover a todos los afectados. */
  async mystery(p, e) {
    const M = MYSTERY_EVENTS[e.key];
    this.focus = p.pawn.group;
    this.board.flashTile(e.at, 0xc89bff);
    this.ui.log(`❓ ${this.name(e.p)} cayó en una casilla misteriosa…`);
    sfx.mystery();
    this.ui.mystery.show(p);
    await this.ui.mystery.spin(e.key);

    const nm = i => this.players[i].name;
    let detail = '';
    if (e.key === 'swapMe') {
      const names = this.players.filter(o => o.index !== e.p).map(o => o.name);
      await this.ui.mystery.pick(names, nm(e.target));
      detail = `${nm(e.p)} ⇄ ${nm(e.target)}`;
    } else if (e.key === 'allTo') {
      await this.ui.mystery.pick(MYSTERY_ZONES, MYSTERY_ZONES[e.zone]);
      detail = e.cell === 0 ? 'Todos regresan a la salida' : `Todos a la casilla ${e.cell}`;
    } else if (e.key === 'swap') {
      detail = `${nm(e.pair[0])} ⇄ ${nm(e.pair[1])}`;
    } else if (e.key === 'frog') {
      detail = `${nm(e.p)} brinca como ranita`;
    } else if (e.key === 'forward' || e.key === 'back') {
      await this.ui.mystery.pick(this.players.map(o => o.name), nm(e.target));
      await this.ui.mystery.pick([1, 2, 3, 4, 5, 6].map(v => `🎲 ${v}`), `🎲 ${e.roll}`);
      const t = this.players[e.target];
      const fwd = e.key === 'forward';
      detail = `${nm(e.target)} ${fwd ? 'avanza' : 'retrocede'} ${e.roll}`;
      if (!fwd && t.pos === 0) detail += ' (ya está en la salida)';
    } else if (e.key === 'rocket') {
      detail = `${nm(e.p)} vuela a la casilla ${e.moves[0]?.to ?? p.pos}`;
    } else {
      detail = 'Todos a un lugar nuevo';
    }
    if (!e.moves.length && !['frog', 'forward', 'back'].includes(e.key)) detail += ' (nadie se movió)';
    this.ui.mystery.result(detail);
    await wait(1.6);
    this.ui.mystery.hide();
    this.ui.log(`${M.icon} <b>${M.title}</b>: ${esc(detail)}`);
    this.ui.toast(`${M.icon} ${M.title}`, esc(detail));
    await this.applyMoves(e.moves);
  }

  /** Cuchara-catapulta: letrero, apunta, carga, lanza y la ficha vuela al destino. */
  async spoonLaunch(p, e, next) {
    const B = this.board;
    this.focus = p.pawn.group;
    this.ui.log(`🥄 ${this.name(e.p)} cayó en una cuchara…`);
    B.flashTile(e.at, 0xffd08a);
    await this.ui.spoon.sign();

    const target = B.cellPosition(e.to);
    this.layoutCell(e.at, false, p);
    await B.spoonAim(e.at, target);
    await p.pawn.hopTo(B.spoonBowlPosition(e.at), 0.3, 0.45);
    const ride = () => p.pawn.position.copy(B.spoonBowlPosition(e.at));
    sfx.creak();
    await B.spoonWindUp(e.at, ride);
    await wait(0.2);
    sfx.launch();
    await B.spoonFire(e.at, ride);
    B.spoonReset(e.at);
    await p.pawn.launchTo(target);
    sfx.land();
    p.pos = e.to;
    B.flashTile(e.to, 0xffd08a);
    this.refresh();
    const dir = e.to > e.at ? '⬆️' : '⬇️';
    this.ui.toast('🥄 ¡Catapultazo!', `${e.at} → ${e.to}`);
    this.ui.log(`🥄 ${this.name(e.p)} salió volando de la ${e.at} a la <b>${e.to}</b> ${dir}`);
    const special = next && next.p === e.p && ['ladder', 'snake', 'pipe'].includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /** Ranita: ruleta de dirección y número de brincos, luego brinca casilla por casilla. */
  async frogJump(p, e, next) {
    this.focus = p.pawn.group;
    if (e.special) {
      this.ui.log(`🐸 ${this.name(e.p)} cayó en una ranita…`);
      this.board.flashTile(e.at, 0x9cff9c);
      this.board.frogHop(e.at);
    }
    sfx.frog();
    this.ui.frog.show(p);
    await this.ui.frog.spin(e.dir, e.jumps);
    this.ui.frog.hide();

    this.layoutCell(e.at, false, p);
    for (let k = 0; k < e.path.length; k++) {
      if (e.bounces.includes(k)) {
        sfx.bounce();
        this.ui.toast('¡Rebote!', '🐸 La ranita topó con la orilla');
      }
      sfx.hop();
      await p.pawn.hopTo(this.board.cellPosition(e.path[k]), 0.32, 0.9);
      p.pos = e.path[k];
      this.refresh();
    }
    sfx.ribbit();
    this.board.flashTile(p.pos, 0x9cff9c);
    const arrow = FROG_DIRS[e.dir].arrow;
    const n = e.jumps;
    this.ui.log(`🐸 ${this.name(e.p)} brincó ${arrow} ${n} casilla${n === 1 ? '' : 's'} hasta la <b>${p.pos}</b>${e.bounces.length ? ' (rebotó)' : ''}`);
    this.ui.toast(`🐸 ${arrow} ${n}`, `Cae en la casilla ${p.pos}`);
    const special = next && next.p === e.p && ['ladder', 'snake', 'pipe'].includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /** Mueve volando a varias fichas a la vez (eventos misteriosos). */
  async applyMoves(moves) {
    if (!moves.length) return;
    const affected = new Set();
    moves.forEach(m => {
      affected.add(m.from);
      affected.add(m.to);
      this.players[m.p].pos = m.to;
    });
    sfx.fly();
    await Promise.all(moves.map(m => {
      const pl = this.players[m.p];
      const here = this.players.filter(o => o.pos === m.to);
      const offset = m.to === 0 ? startSlot(pl.index) : slotOffset(here.indexOf(pl), here.length);
      return pl.pawn.flyTo(this.board.cellPosition(m.to).add(offset));
    }));
    this.refresh();
    await Promise.all([...affected].map(c => this.layoutCell(c)));
  }

  async walk(p, e) {
    const total = this.total;
    this.layoutCell(e.from, false, p);
    this.focus = p.pawn.group;
    for (let k = 0; k < e.path.length; k++) {
      const cell = e.path[k];
      if (k > 0 && e.path[k - 1] === total && e.bounced) {
        sfx.bounce();
        this.ui.toast('¡Rebote!');
      }
      sfx.hop();
      const pos = cell === 0
        ? this.board.cellPosition(0).add(startSlot(p.index))
        : this.board.cellPosition(cell);
      await p.pawn.hopTo(pos);
      p.pos = cell;
      this.refresh();
    }
    sfx.land();
    if (p.pos > 0) this.board.flashTile(p.pos);
    if (e.bounced) this.ui.log(`↩️ ${this.name(p.index)} rebotó hasta la casilla ${p.pos}`);
  }

  async win(p, s) {
    this.ui.setTurn(p, false);
    this.refresh();
    this.ui.log(`🏆 <b>${esc(p.name)}</b> ¡ganó la partida!`);
    this.ui.toast(`🏆 ¡${esc(p.name)} gana!`);
    sfx.win();
    this.focus = p.pawn.group;
    this.confetti.burst(p.pawn.position.clone().add(new THREE.Vector3(0, 0.5, 0)));
    await p.pawn.celebrate(3);
    const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const parts = [
      pl(s.rolls, 'tiro'), pl(s.ladders, 'escalera'), pl(s.snakes, 'serpiente'),
      pl(s.pipes, 'tubería'), `${pl(s.duelsWon, 'duelo')} ganado${s.duelsWon === 1 ? '' : 's'}`,
    ];
    this.ui.showWin(p, parts.join(' · '), this.players, this.total);
    this.onWin?.(p);
  }
}
