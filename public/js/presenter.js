// Presenter: anima en 3D los eventos que produce el motor (local o servidor).
import * as THREE from 'three';
import { Board, slotOffset, startSlot } from './board.js';
import { Pawn } from './pawn.js';
import { sfx } from './audio.js';
import { wait, esc, tween, ease, settings } from './utils.js';
import { MatchHistory } from './history.js';
import { DUEL_MODES, PLAYER_COLORS, MYSTERY_EVENTS, MYSTERY_ZONES, FROG_DIRS, CANNON_MODES, HOOK_MODES, HOOK_EFFECTS, ROCKET_MODES, ROCKET_COUNTRIES, STUN_BLOCKED, CELL as CELL_SIZE, TILE_TOP as TILE_LIFT } from './config.js';
import { frogPath, bowlLine } from './engine.js';

// eventos que siguen a un movimiento en la misma casilla (la ficha no se reacomoda antes de ellos)
/** Mueve `obj` en un arco (parábola) de `from` a `to` con altura `h`. */
function tweenArc(duration, obj, from, to, h) {
  return tween(duration, (e, t) => {
    obj.position.lerpVectors(from, to, t);
    obj.position.y = from.y + (to.y - from.y) * t + Math.sin(Math.PI * t) * h;
  });
}

const CHAINED = ['ladder', 'snake', 'pipe', 'frog', 'spoon', 'mystery', 'cannon', 'robotStart', 'bomb', 'bombFound', 'rocket', 'hookStart', 'bowlStart'];

// Mensajes cuando alguien regresa a la salida (se elige uno "al azar", igual para todos los jugadores)
const PAL_LOBBY = ['Pal lobby pa', 'Pal lobby', 'Pal Lobby Crack'];
const palLobby = seed => PAL_LOBBY[Math.abs(Math.round(seed)) % PAL_LOBBY.length];
const TODOS_AL_INICIO = "¡Órale todos, a chingar a su madre pa' allá!";

/** Bala de cañón (esfera de hierro). */
function makeBall() {
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.17, 20, 14),
    BALL_MAT || (BALL_MAT = new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.3, metalness: 0.8 }))
  );
  ball.castShadow = true;
  return ball;
}
let BALL_MAT = null;

/** Bola de boliche 🎳 (azul brillante con sus tres hoyos). */
function makeBowlingBall() {
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 24, 16),
    new THREE.MeshStandardMaterial({ color: 0x2742a8, metalness: 0.3, roughness: 0.15 })
  );
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x0b0e1a });
  [[0, 0.1, 0.17], [-0.06, 0.16, 0.1], [0.06, 0.16, 0.1]].forEach(([x, y, z]) => {
    const h = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), holeMat);
    h.position.set(x, y, z);
    ball.add(h);
  });
  ball.castShadow = true;
  return ball;
}
const disposeTree = obj => obj.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });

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
    this.history = new MatchHistory();   // historial de movimientos y duelos de la partida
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
    this.ui.robot.hide();
    this.ui.wires.hide();
    this.ui.aim.hide();
    this.ui.history?.hide();
    this.ui.clearToasts?.();
    this.setReticle(null);
    this.hands?.forEach((_, i) => this.releaseHand(i, true));
    this.board?.clearPreview();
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
    this.history.reset(this.players);
    this.ui.clearLog();
    const d = options.dice || 1;
    this.ui.log(`¡Comienza la partida! Llega primero a la casilla <b>${this.total}</b> · ${d} dado${d > 1 ? 's' : ''}.`);
    this.refresh();
  }

  refresh(current = this.current) {
    this.ui.renderPlayers(this.players, current, this.total);
    this.ui.history?.refresh();
  }

  /** Reanuda una partida en curso con el estado que manda el servidor (reconexión). */
  restore(snap) {
    this.players.forEach((p, i) => {
      p.pos = snap.positions[i];
      p.frozen = snap.frozen[i];
      p.frozenKind = snap.frozenKind?.[i] || (p.frozen ? 'ice' : null);
      p.away = snap.away[i];
      if (snap.left[i]) p.cpu = true;
      p.pawn.setFrozen(p.frozen > 0 && p.frozenKind !== 'stun');
      p.pawn.setStunned(p.frozen > 0 && p.frozenKind === 'stun');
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
    } else if (snap.phase === 'robot' && snap.robot) {
      this.robotAwait(this.players[snap.robot.p], snap.robot);
    } else if (snap.phase === 'wires' && snap.pending) {
      this.wiresAwait(this.players[snap.pending.p], snap.pending);
    } else if (snap.phase === 'bowl' && snap.pending) {
      this.bowlAwait(this.players[snap.pending.p], snap.pending);
    } else if ((snap.phase === 'aim' || snap.phase === 'hook') && snap.pending) {
      this.aimAwait(this.players[snap.pending.p], snap.pending);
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
        try { this.history.record(events[i]); } catch (err) { console.error('Historial', err); }
        try {
          await this.handle(events[i], events[i + 1]);
        } catch (err) {
          // si una animación falla, se sigue con los demás eventos (si no, no llegaría el
          // siguiente turno y la partida se quedaría trabada)
          console.error('Error al animar el evento', events[i].t, err);
          this.recover(events[i]);
        }
      }
    }).catch(err => console.error(err)).finally(() => { this.pending--; });
    this.queue = run;
    return run;
  }

  /** Tras un error de animación: deja la ficha donde debe quedar según el evento. */
  recover(e) {
    const p = e.p != null ? this.players[e.p] : null;
    if (!p) return;
    const to = e.to ?? (e.path ? e.path[e.path.length - 1] : null);
    if (to == null) return;
    p.pos = to;
    p.pawn.group.visible = true;
    p.pawn.group.rotation.set(0, 0, 0);
    this.layoutCell(to, true);
    this.refresh();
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
        const special = next && next.p === e.p && CHAINED.includes(next.t);
        if (!special) await this.layoutCell(p.pos);
        break;
      }
      case 'ladder': {
        const ladder = this.board.ladders[e.from];
        this.ui.toast('🪜 ¡Escalera!', `${e.from} → ${e.to}`);
        this.ui.log(`🪜 ${this.name(e.p)} sube de ${e.from} a <b>${e.to}</b>`);
        sfx.ladder();
        if (!settings.moveAnim) {
          // sin animación de movimiento: se ve la escalera y la ficha aparece arriba
          await this.board.highlight('ladder', e.from, true);
          await wait(0.35);
          p.pawn.position.copy(this.board.cellPosition(e.to));
          this.board.highlight('ladder', e.from, false);
        } else {
          await Promise.all([
            this.board.highlight('ladder', e.from, true),
            p.pawn.hopTo(ladder.curve.getPointAt(0).add(new THREE.Vector3(0, 0.04, 0)), 0.18, 0.25),
          ]);
          await p.pawn.followCurve(ladder.curve, 0.5 + ladder.length * 0.13, { lift: 0.04 });
          this.board.highlight('ladder', e.from, false);
          await p.pawn.hopTo(this.board.cellPosition(e.to), 0.18, 0.2);
        }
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
        if (!settings.moveAnim) {
          await this.board.highlight('snake', e.from, true);
          await wait(0.35);
          p.pawn.position.copy(this.board.cellPosition(e.to));
          this.board.highlight('snake', e.from, false);
        } else {
          await Promise.all([
            this.board.highlight('snake', e.from, true),
            p.pawn.hopTo(snake.curve.getPointAt(0).add(new THREE.Vector3(0, 0.12, 0)), 0.2, 0.3),
          ]);
          await p.pawn.followCurve(snake.curve, 0.7 + snake.length * 0.14, { lift: 0.12, wobble: 0.25 });
          this.board.highlight('snake', e.from, false);
          await p.pawn.hopTo(this.board.cellPosition(e.to), 0.18, 0.2);
        }
        p.pos = e.to;
        this.board.flashTile(e.to, 0xff8080);
        this.refresh();
        await this.layoutCell(p.pos);
        break;
      }
      case 'pipe': {
        const fwd = e.to > e.from;
        this.ui.toast('🧪 ¡Tubería!', `${e.from} → ${e.to} · ${fwd ? '¡Avanzas!' : '¡Retrocedes!'}`);
        this.ui.log(`🧪 ${this.name(e.p)} entra a la tubería ${e.from} y sale en <b>${e.to}</b> ${fwd ? '⬆️' : '⬇️'}`);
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
        if (e.ctx === 'robot') this.robotAwait(p, e);
        else if (e.ctx === 'wires') this.wiresAwait(p, e);
        else if (e.ctx === 'aim' || e.ctx === 'hook') this.aimAwait(p, e);
        else if (e.ctx === 'bowl') this.bowlAwait(p, e);
        else this.ui.duel.prompt(e.side, this.canAct(e.p), p.cpu);
        break;
      case 'bombFound':
        await this.bombFound(p, e);
        break;
      case 'wireCut':
        await this.wireCut(p, e);
        break;
      case 'bombDefused':
        await this.bombDefused(p, e, next);
        break;
      case 'noDuel': {
        const f = this.players[e.frozen];
        const why = this.stuckWord(e.frozen);
        this.ui.toast(`${why.icon} ¡No hay duelo!`, `${esc(f.name)} ${why.text}`);
        this.ui.log(`${why.icon} No hubo duelo en la casilla ${e.cell}: ${this.name(e.frozen)} ${why.text}`);
        f.pawn.knock?.();
        await wait(next?.t === 'bat' ? 0.8 : 1.4);
        break;
      }
      case 'stunnedSkip': {
        const ice = e.frozenKind === 'ice';
        const what = STUN_BLOCKED[e.kind] || 'una casilla especial';
        this.board.flashTile(e.cell, 0x9aa3b5);
        this.ui.toast(`${ice ? '❄️' : '💫'} ¡${esc(p.name)} ${ice ? 'está congelado' : 'está aturdido'}!`, `Cayó en ${what}, pero así no puede hacer nada`);
        this.ui.log(`${ice ? '❄️' : '💫'} ${this.name(e.p)} cayó en ${what} (casilla ${e.cell}), pero ${ice ? 'está congelado' : 'está aturdido'}: no pasa nada`);
        p.pawn.knock?.();
        await wait(1.3);
        break;
      }
      case 'hookStart':
        await this.hookStart(p, e, next);
        break;
      case 'hook':
        await this.hook(p, e, next);
        break;
      case 'cannonShot':
        await this.cannonShot(p, e);
        break;
      case 'rocket':
        await this.rocket(p, e, next);
        break;
      case 'robotStart':
        this.focus = p.pawn.group;
        this.ui.log(`🤖 ${this.name(e.p)} cayó en una ranita robot: ¡elige a dónde brincar!`);
        this.board.flashTile(e.at, 0x5dffb0);
        this.board.frogHop(e.at);
        sfx.robot();
        this.ui.toast('🤖 ¡Ranita robot!', 'Elige dirección y brincos');
        await this.layoutCell(p.pos);
        break;
      case 'cannon':
        await this.cannon(p, e, next);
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
          home: `🏆 <b>${W}</b> se queda · 🏠 <b>${L}</b>: ¡${(this.lobbyMsg = palLobby(e.loser + e.wSum * 3 + e.lSum))}!`,
          swing: `🏆 <b>${W}</b> avanza ${e.wSum} · ⬇️ <b>${L}</b> retrocede ${e.lSum}`,
          freeze: `🏆 <b>${W}</b> avanza ${e.wSum - e.lSum} · ❄️ <b>${L}</b> queda congelado`,
          bat: `🏆 <b>${W}</b> gana · 🏏 ¡batazo a <b>${L}</b>!`,
        }[e.mode];
        this.ui.duel.result(e.winSide, outcome);
        sfx.clash();
        await wait(2.2);
        this.ui.duel.hide();
        this.ui.log(`⚔️ ${outcome}`);
        this.ui.toast(`${DUEL_MODES[e.mode].icon} ¡${W} gana el duelo!`, outcome.replace(/<\/?b>/g, ''));
        break;
      }
      case 'toStart': {
        this.focus = p.pawn.group;
        p.pos = 0;
        sfx.fly();
        this.layoutCell(e.from);
        const msg = this.lobbyMsg || palLobby(e.p + e.from);
        this.lobbyMsg = null;
        await p.pawn.flyTo(this.board.cellPosition(0).add(startSlot(p.index)));
        this.ui.toast(`🏠 ¡${msg}!`, this.name(e.p));
        this.ui.log(`🏠 ${this.name(e.p)} regresa a la salida: ¡${msg}!`);
        this.refresh();
        await wait(0.9);
        break;
      }
      case 'freeze':
        p.frozen = e.turns || 1;
        this.ui.log(`❄️ ${this.name(e.p)} queda congelado ${p.frozen} turno${p.frozen === 1 ? '' : 's'}`);
        p.frozenKind = 'ice';
        p.pawn.setFrozen(true);
        sfx.freeze();
        await wait(0.6);
        break;
      case 'frozenSkip': {
        this.focus = p.pawn.group;
        this.ui.setTurn(p, false);
        const left = e.left > 0 ? ` (le ${e.left === 1 ? 'queda 1 turno' : `quedan ${e.left} turnos`})` : '';
        if (e.kind === 'stun') {
          this.ui.log(`💫 ${this.name(e.p)} sigue aturdido y no se puede mover${left}`);
          this.ui.toast('💫 ¡Aturdido!', `${this.name(e.p)} no se puede mover${left}`);
          sfx.thud();
          p.pawn.knock();
        } else {
          this.ui.log(`❄️ ${this.name(e.p)} está congelado y pierde su turno${left}`);
          this.ui.toast('❄️ ¡Congelado!', `${this.name(e.p)} pierde este turno${left}`);
          sfx.freeze();
        }
        await wait(1.6);
        p.frozen = e.left ?? 0;
        if (e.unfreeze) {
          p.frozen = 0;
          p.frozenKind = null;
          p.pawn.setFrozen(false);
          p.pawn.setStunned(false);
        }
        this.refresh();
        break;
      }
      case 'bomb':
        await this.bomb(p, e, next);
        break;
      case 'extra':
        this.ui.log(`${e.lucky ? '🍀' : '✨'} ${this.name(e.p)} tira otra vez`);
        if (!e.lucky) this.ui.toast('¡Turno extra!', e.multi ? 'Todos los dados iguales' : 'Sacaste 6');
        break;
      case 'bat':
        await this.batNoChain(p, e);
        break;
      case 'gather':
        // ranita para todos: todos vienen a la casilla ❓ y desde ahí brincan
        this.focus = p.pawn.group;
        this.ui.toast(`🐸 ¡Todos a la casilla ${e.at}!`, 'Y desde ahí brinca cada quien');
        this.ui.log(`🐸 ¡Ranita para todos! Todos van a la casilla <b>${e.at}</b> de ${this.name(e.p)} y brincan desde ahí`);
        await this.applyMoves(e.moves);
        await this.layoutCell(e.at);
        await wait(0.4);
        break;
      case 'cannonAll':
        await this.cannonAll(p, e);
        break;
      case 'hookAll':
        await this.hookAll(p, e);
        break;
      case 'fxSkip':
        this.ui.toast(`🏁 ${esc(p.name)} sigue en la salida`, 'Desde ahí no puede hacer eso: no pasa nada');
        this.ui.log(`🏁 ${this.name(e.p)} sigue en la salida: desde ahí no puede hacer ${MYSTERY_EVENTS[e.key]?.icon ?? ''} ${esc(MYSTERY_EVENTS[e.key]?.title ?? '')}`);
        await wait(1.2);
        break;
      case 'bowlStart':
        this.focus = p.pawn.group;
        this.board.flashTile(e.at, 0xe8b97a);
        sfx.mystery();
        this.ui.toast(e.mode === 'all' ? '🎳 ¡BOLERA PARA TODOS! 🎳' : '🎳 ¡CASA BOLERA! 🎳',
          e.mode === 'all' ? `${esc(p.name)} acomoda a todos en fila y tira la bola` : `${esc(p.name)} va a tirar la bola`);
        this.ui.log(`🎳 ${this.name(e.p)} ${e.mode === 'all' ? 'tiene la bola para todos' : 'cayó en la casa bolera'}${e.ask ? ': ¡elige hacia dónde tirar!' : ''}`);
        await this.layoutCell(p.pos);
        await wait(0.9);
        break;
      case 'bowl':
        await this.bowlRoll(p, e);
        break;
      case 'say':
        // un bot comenta la jugada (sale en el chat de la derecha, como los mensajes de los jugadores)
        this.onSay?.(e.p, e.text);
        await wait(0.15);
        break;
      case 'lucky':
        // 🍀 0.01%: al terminar en una casilla le toca un tiro más
        this.focus = p.pawn.group;
        this.board.flashTile(e.cell, 0x7dff7d);
        sfx.stake();
        this.ui.toast('🍀 ¡Enhorabuena, es tu día de suerte!', `${this.name(e.p)}, tira un dado más`, { big: true, ms: 5000 });
        this.ui.log(`🍀 <b>${this.name(e.p)}</b>: ¡enhorabuena, es tu día de suerte! Tira un dado más`);
        this.confetti.burst(p.pawn.position.clone().add(new THREE.Vector3(0, 0.5, 0)));
        await p.pawn.celebrate(1);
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
    if (e.who != null) {
      // efecto de casilla: segunda ruleta "el efecto es para" (un jugador o 👥 todos)
      const ALL = '👥 Todos';
      if (e.pick) {
        // primero: 🙋 yo | 👥 todos | 🎲 al azar; con "al azar", otra ruleta con todos los jugadores
        const OPTS = { me: `🙋 ${nm(e.p)}`, all: ALL, random: '🎲 Al azar' };
        await this.ui.mystery.pick(Object.values(OPTS), OPTS[e.pick]);
        if (e.pick === 'random') await this.ui.mystery.pick(this.players.map(o => o.name), nm(e.who));
      } else {
        await this.ui.mystery.pick([...this.players.map(o => o.name), ALL], e.who === 'all' ? ALL : nm(e.who));
      }
      detail = e.who === 'all' ? `${M.icon} ${M.title} · 👥 ¡para todos!` : `${nm(e.who)} hace: ${M.icon} ${M.title}`;
    } else if (e.key === 'missiles') {
      detail = `${nm(e.p)} tiene el botón rojo 🚀`;
    } else if (e.key === 'swapMe') {
      const names = this.players.filter(o => o.index !== e.p).map(o => o.name);
      await this.ui.mystery.pick(names, nm(e.target));
      detail = `${nm(e.p)} ⇄ ${nm(e.target)}`;
    } else if (e.key === 'allTo') {
      await this.ui.mystery.pick(MYSTERY_ZONES, MYSTERY_ZONES[e.zone]);
      detail = e.cell === 0 ? TODOS_AL_INICIO : `Todos a la casilla ${e.cell}`;
    } else if (e.key === 'swap') {
      detail = `${nm(e.pair[0])} ⇄ ${nm(e.pair[1])}`;
    } else if (e.key === 'frog') {
      detail = `${nm(e.p)} brinca como ranita`;
    } else if (e.key === 'comeHere') {
      detail = `${nm(e.p)} lanza la cadena…`;
    } else if (e.key === 'forward' || e.key === 'back') {
      await this.ui.mystery.pick(this.players.map(o => o.name), nm(e.target));
      await this.ui.mystery.pick([1, 2, 3, 4, 5, 6].map(v => `🎲 ${v}`), `🎲 ${e.roll}`);
      const t = this.players[e.target];
      const fwd = e.key === 'forward';
      detail = `${nm(e.target)} ${fwd ? 'avanza' : 'retrocede'} ${e.roll}`;
      if (!fwd && t.pos === 0) detail += ' (ya está en la salida)';
      else if (!fwd && e.moves?.some(m => m.p === e.target && m.to === 0)) detail += ` · ¡${palLobby(e.target + e.roll)}!`;
    } else if (e.key === 'rocket') {
      detail = `${nm(e.p)} vuela a la casilla ${e.moves[0]?.to ?? p.pos}`;
    } else {
      detail = 'Todos a un lugar nuevo';
    }
    const blocked = e.blocked || [];
    if ((e.key === 'forward' || e.key === 'back') && blocked.length) {
      const why = this.stuckWord(e.target);
      detail = `${why.icon} ${nm(e.target)} ${why.text}: no se puede mover`;
    } else if (blocked.length) {
      const names = blocked.map(nm).join(', ');
      detail += ` · ${this.stuckWord(blocked[0]).icon} ${names} no se ${blocked.length === 1 ? 'puede' : 'pueden'} mover`;
    } else if (!e.moves.length && e.who == null && !['frog', 'forward', 'back', 'missiles'].includes(e.key)) detail += ' (nadie se movió)';
    this.ui.mystery.result(detail);
    await wait(blocked.length ? 2.2 : 1.6);
    this.ui.mystery.hide();
    this.ui.log(`${M.icon} <b>${M.title}</b>: ${esc(detail)}`);
    this.ui.toast(`${M.icon} ${M.title}`, esc(detail));
    if (blocked.length) {
      blocked.forEach(i => this.players[i].pawn.knock?.());
      const one = blocked.length === 1;
      const why = this.stuckWord(blocked[0]);
      await wait(0.8);
      this.ui.toast(`${why.icon} ¡${one ? 'No se puede' : 'No se pueden'} mover!`,
        `${esc(blocked.map(nm).join(', '))} ${one ? why.text : why.textMany}`);
    }
    if (e.forced?.length) await this.supernatural(e.forced);
    await this.applyMoves(e.moves);
    e.moves.forEach(m => this.releaseHand(m.p));
  }

  /* ---------- ✋ Fuerza sobrenatural: mueve a un aturdido ---------- */
  /** Una mano blanca baja sobre cada ficha aturdida que se va a mover, con un letrero. */
  async supernatural(indices) {
    const names = indices.map(i => this.players[i].name);
    const one = names.length === 1;
    const who = one ? names[0] : names.join(', ');
    this.ui.toast(`✋ Pese a que ${esc(who)} ${one ? 'está aturdido' : 'están aturdidos'}…`,
      `…una fuerza sobrenatural ${one ? 'lo' : 'los'} mueve hacia su nuevo destino`, { ms: 3200 });
    this.ui.log(`✋ Pese a que ${esc(who)} ${one ? 'está aturdido' : 'están aturdidos'}, una fuerza sobrenatural ${one ? 'lo' : 'los'} mueve hacia su nuevo destino`);
    sfx.mystery();
    await Promise.all(indices.map(i => this.attachHand(i)));
    await wait(0.6);
  }

  /** Textura de la mano: una mano blanca dibujada (dedos hacia abajo, como si fuera a agarrar la ficha) con brillo azulado. */
  handTexture() {
    if (this.handTex) return this.handTex;
    const S = 160;
    const a = document.createElement('canvas');
    a.width = a.height = S;
    const ga = a.getContext('2d');
    const pill = (x, y, w, h) => {   // rectángulo con puntas redondas
      const r = w / 2;
      ga.beginPath();
      ga.moveTo(x, y + r);
      ga.arc(x + r, y + r, r, Math.PI, 0);
      ga.lineTo(x + w, y + h - r);
      ga.arc(x + r, y + h - r, r, 0, Math.PI);
      ga.closePath();
      ga.fill();
    };
    ga.fillStyle = '#ffffff';
    // palma arriba y los dedos colgando hacia la ficha
    pill(44, 16, 72, 70);
    [[46, 58, 15, 66], [64, 60, 15, 80], [82, 60, 15, 76], [100, 58, 14, 60]].forEach(([x, y, w, h]) => pill(x, y, w, h));
    ga.save();
    ga.translate(46, 54);
    ga.rotate(0.75);
    pill(-8, -4, 16, 46);   // pulgar
    ga.restore();
    ga.strokeStyle = 'rgba(160, 185, 220, 0.9)';
    ga.lineWidth = 2;
    [[61, 70], [79, 72], [97, 70]].forEach(([x, y]) => { ga.beginPath(); ga.moveTo(x, y); ga.lineTo(x, y + 40); ga.stroke(); });   // separación de dedos
    const b = document.createElement('canvas');
    b.width = b.height = S;
    const gb = b.getContext('2d');
    gb.shadowColor = 'rgba(150, 200, 255, 0.95)';
    gb.shadowBlur = 22;
    gb.drawImage(a, 0, 0);
    gb.drawImage(a, 0, 0);
    this.handTex = new THREE.CanvasTexture(b);
    this.handTex.colorSpace = THREE.SRGBColorSpace;
    return this.handTex;
  }

  /** La mano baja sobre la ficha i y la sigue a donde vaya (hasta releaseHand). */
  attachHand(i) {
    const pl = this.players[i];
    this.releaseHand(i, true);
    const hand = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.handTexture(), transparent: true, depthWrite: false, opacity: 0 }));
    hand.scale.set(0.9, 0.9, 1);
    hand.renderOrder = 20;
    hand.frustumCulled = false;   // si no, nunca se dibuja (y nunca se actualiza su posición) mientras siga en el origen
    hand.position.copy(pl.pawn.position).add(new THREE.Vector3(0, pl.pawn.worldHeight + 2, 0));
    this.scene.add(hand);
    const state = { hand, drop: 1.6 };
    (this.hands ||= new Map()).set(i, state);
    hand.onBeforeRender = () => {
      const t = performance.now() / 1000;
      hand.position.copy(pl.pawn.position).add(new THREE.Vector3(0, pl.pawn.worldHeight + 0.35 + state.drop + Math.sin(t * 5) * 0.04, 0));
    };
    this.burst(pl.pawn.position.clone().add(new THREE.Vector3(0, pl.pawn.worldHeight * 0.5, 0)), 0xdfefff, 0.5);
    return tween(0.55, k => { state.drop = 1.6 * (1 - k); hand.material.opacity = k; }, ease.outCubic);
  }

  /** La mano suelta la ficha y se desvanece. */
  releaseHand(i, instant = false) {
    const s = this.hands?.get(i);
    if (!s) return;
    this.hands.delete(i);
    const done = () => { this.scene.remove(s.hand); s.hand.material.dispose(); };
    if (instant) return done();
    tween(0.4, k => { s.drop = k * 1.2; s.hand.material.opacity = 1 - k; }).then(done);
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
    if (!B.spoons[e.at]) {
      // la cuchara salió de la caja ❓ (no hay cuchara en esta casilla): sale volando directo
      sfx.launch();
      await p.pawn.launchTo(target);
      sfx.land();
      p.pos = e.to;
      B.flashTile(e.to, 0xffd08a);
      this.refresh();
      this.ui.toast('🥄 ¡Cucharazo!', `${e.at} → ${e.to}`);
      this.ui.log(`🥄 ${this.name(e.p)} salió volando de la ${e.at || 'salida'} a la <b>${e.to}</b> ${e.to > e.at ? '⬆️' : '⬇️'}`);
      const special0 = next && next.p === e.p && CHAINED.includes(next.t);
      if (!special0) await this.layoutCell(p.pos);
      return;
    }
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
    this.ui.toast('Opcional😎', `${e.at} → ${e.to}`);
    this.ui.log(`🥄 ${this.name(e.p)} salió volando de la ${e.at} a la <b>${e.to}</b> ${dir}`);
    const special = next && next.p === e.p && CHAINED.includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /** Ranita: ruleta de dirección y número de brincos, luego brinca casilla por casilla. */
  async frogJump(p, e, next) {
    this.focus = p.pawn.group;
    if (e.robot) {
      this.ui.robot.hide();
      this.board.clearPreview();
      if (e.auto) {
        // la CPU (o alguien en automático): la ranita robot "calcula" con su ruleta
        sfx.robot();
        this.ui.frog.show(p, true);
        await this.ui.frog.spin(e.dir, e.jumps);
        this.ui.frog.hide();
      } else {
        sfx.robot();
        this.ui.toast(`🤖 ${FROG_DIRS[e.dir].arrow} ${e.jumps}`, `${this.name(e.p)} eligió su brinco`);
        await wait(0.6);
      }
    } else {
      if (e.special) {
        this.ui.log(`🐸 ${this.name(e.p)} cayó en una ranita…`);
        this.board.flashTile(e.at, 0x9cff9c);
        this.board.frogHop(e.at);
      }
      sfx.frog();
      this.ui.frog.show(p);
      await this.ui.frog.spin(e.dir, e.jumps);
      this.ui.frog.hide();
    }

    this.layoutCell(e.at, false, p);
    if (!settings.moveAnim && e.path.length) {
      // sin animación de movimiento: cae directo en la última casilla
      if (e.bounces.length) this.ui.toast('¡Rebote!', '🐸 La ranita topó con la orilla');
      sfx.hop();
      p.pos = e.path[e.path.length - 1];
      p.pawn.position.copy(this.board.cellPosition(p.pos));
      this.refresh();
      await wait(0.2);
    }
    for (let k = 0; settings.moveAnim && k < e.path.length; k++) {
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
    this.ui.log(`${e.robot ? '🤖' : '🐸'} ${this.name(e.p)} brincó ${arrow} ${n} casilla${n === 1 ? '' : 's'} hasta la <b>${p.pos}</b>${e.bounces.length ? ' (rebotó)' : ''}`);
    this.ui.toast(`${e.robot ? '🤖' : '🐸'} ${arrow} ${n}`, `Cae en la casilla ${p.pos}`);
    const special = next && next.p === e.p && CHAINED.includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /** Ranita robot: abre el panel para elegir (o muestra que otro está eligiendo). */
  robotAwait(p, e) {
    const canChoose = this.canAct(e.p);
    this.ui.setTurn(p, false);
    this.ui.robot.open(p, {
      canChoose,
      isCpu: p.cpu,
      onPreview: (dir, jumps) => {
        const { path } = frogPath(this.board.layout, e.at, dir, jumps);
        this.board.showPreview(path);
        const cell = path[path.length - 1];
        return { cell, desc: this.board.describeCell(cell) };
      },
      onChoose: choice => this.onRobotChoose?.(choice),
    });
  }

  /** Cómo decir que alguien no se puede mover: aturdido 💫 o congelado ❄️. */
  stuckWord(i) {
    const q = this.players[i];
    return q?.frozenKind === 'ice'
      ? { icon: '❄️', text: 'está congelado', textMany: 'están congelados' }
      : { icon: '💫', text: 'está aturdido', textMany: 'están aturdidos' };
  }

  /** La bala sale del cañón directo a la ficha de e.target y la deja aturdida. */
  async fireAt(p, e, subtitle) {
    const B = this.board;
    const victim = this.players[e.target];
    const target = victim.pawn.position.clone().add(new THREE.Vector3(0, victim.pawn.worldHeight * 0.5, 0));
    await B.cannonAim(e.at, target);
    const shot = makeBall();
    shot.position.copy(B.cannonMuzzle(e.at));
    this.scene.add(shot);
    sfx.boom();
    B.cannonRecoil(e.at);
    this.focus = shot;
    const dist = shot.position.distanceTo(target);
    const flight = 0.5 + dist * 0.05;
    if (e.dodged) {
      // ¡lo esquiva!: brinca de lado justo antes del impacto y la bala sigue de largo
      const from = shot.position.clone();
      const dir = target.clone().sub(from).setY(0).normalize();
      const past = target.clone().addScaledVector(dir, 2.6).setY(0.1);
      const home = victim.pawn.position.clone();
      const aside = home.clone().add(new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(0.62));
      await Promise.all([
        tweenArc(flight * 1.45, shot, from, past, 0.6 + dist * 0.08),
        wait(flight * 0.6).then(() => victim.pawn.hopTo(aside, 0.2, 0.55)),
      ]);
      this.scene.remove(shot);
      shot.geometry.dispose();
      B.cannonReset(e.at);
      this.setReticle(null);
      sfx.land();
      this.ui.toast(`🤸 ¡${esc(victim.name)} lo esquivó!`, 'La bala pasó de largo');
      this.ui.log(`🤸 ${this.name(e.target)} esquivó el cañonazo de ${this.name(e.p)}`);
      await wait(0.6);
      await victim.pawn.hopTo(home, 0.22, 0.3);
      this.refresh();
      this.focus = p.pawn.group;
      await wait(0.4);
      return;
    }
    await tweenArc(flight, shot, shot.position.clone(), target, 0.6 + dist * 0.08);
    this.scene.remove(shot);
    shot.geometry.dispose();
    B.cannonReset(e.at);
    this.setReticle(null);
    await this.stunHit(e.hit, e.turns, target, subtitle);
    this.refresh();
    this.focus = p.pawn.group;
    await wait(0.4);
  }

  /* ---------- Mira 🎯 sobre la ficha a la que se apunta ---------- */
  /** Pone la mira sobre la ficha del jugador i (null la quita). Se "cierra" sobre la ficha al aparecer. */
  setReticle(i) {
    if (this.reticle) {
      this.scene.remove(this.reticle.group);
      this.reticle.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
      this.reticle = null;
    }
    if (i == null || !this.players[i]) return;
    const pawn = this.players[i].pawn;
    const mat = () => new THREE.MeshBasicMaterial({ color: 0xff3b2f, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide });
    const group = new THREE.Group();
    const spin = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.46, 0.53, 48), mat());
    const inner = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.235, 32), mat());
    spin.add(ring, inner);
    for (let k = 0; k < 4; k++) {   // las 4 marcas de la mira
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.24), mat());
      const a = (k / 4) * Math.PI * 2;
      tick.position.set(Math.sin(a) * 0.56, Math.cos(a) * 0.56, 0);
      tick.rotation.z = -a;
      spin.add(tick);
    }
    spin.rotation.x = -Math.PI / 2;
    group.add(spin);
    group.renderOrder = 30;
    group.traverse(o => { o.renderOrder = 30; });
    const t0 = performance.now();
    ring.onBeforeRender = () => {
      const t = (performance.now() - t0) / 1000;
      const lock = Math.min(1, t / 0.45);                  // se cierra sobre la ficha
      const s = (1 + (1 - lock) * 1.6) * (1 + Math.sin(t * 7) * 0.05 * lock);
      group.position.set(pawn.position.x, 0.14 + (TILE_LIFT), pawn.position.z);
      group.scale.setScalar(s * 1.15);
      spin.rotation.z = t * 1.4;
    };
    this.scene.add(group);
    this.reticle = { group, i };
    sfx.tick();
  }

  /** Panel de la mira: elegir a quién dispararle. */
  aimAwait(p, e) {
    this.ui.setTurn(p, false);
    const canChoose = this.canAct(e.p);
    this.ui.aim.open(p, {
      kind: e.ctx || e.kind,
      effect: e.effect,
      targets: e.targets.map(i => this.players[i]),
      canChoose,
      isCpu: p.cpu,
      onSelect: i => { this.setReticle(i); this.focus = this.players[i].pawn.group; },
      onChoose: i => this.onRobotChoose?.({ target: i }),
    });
    this.focus = p.pawn.group;
  }

  /* ---------- ¡Ven aquí! ⛓️ ---------- */
  async hookStart(p, e, next) {
    this.focus = p.pawn.group;
    this.board.flashTile(e.at, 0x9aa3b5);
    sfx.mystery();
    this.ui.log(`⛓️ ${this.name(e.p)}: ¡Ven aquí!`);
    if (e.mode === 'none') {
      this.ui.toast('⛓️ ¡Ven aquí!', 'No hay a quién traerse');
      await wait(1);
      return;
    }
    // 1) ruleta 50/50: ¿se lo trae a pelear o le da un batazo?
    const bat = e.effect === 'bat';
    this.ui.mystery.show(p, { title: '⛓️ ¡VEN AQUÍ! ⛓️', who: 'lanza la cadena', label: '¿Qué le toca?', icon: '⛓️', theme: 'cannon' });
    await this.ui.mystery.spin(bat ? 'bat' : 'pull', HOOK_EFFECTS, 8);
    this.ui.mystery.result(bat ? '🏏 ¡Se lo trae y lo saca volando para atrás!' : '⛓️ ¡Se lo trae a pelear!');
    await wait(0.9);
    // 2) ruleta: ¿quién elige?
    const title = bat ? '🏏 ¡BATAZO! 🏏' : '⛓️ ¡VEN AQUÍ! ⛓️';
    this.ui.mystery.show(p, { title, who: 'lanza la cadena', label: 'Cadena', icon: bat ? '🏏' : '⛓️', theme: 'cannon' });
    await this.ui.mystery.spin(e.mode, HOOK_MODES, 8);
    this.ui.mystery.result(e.mode === 'pick'
      ? `🫵 ¡${p.name} elige a quién ${bat ? 'batear' : 'traerse'}!`
      : `🎲 La cadena va a agarrar a alguien al azar…`);
    await wait(1.1);
    this.ui.mystery.hide();
    if (e.mode === 'random' && next?.t === 'hook') {
      // ruleta de jugadores para el que sale al azar
      const names = e.targets.map(i => this.players[i].name);
      this.ui.mystery.show(p, { title, who: 'lanza la cadena', label: 'Cadena', icon: '🎲', theme: 'cannon' });
      await this.ui.mystery.pick(names, this.players[next.target].name);
      this.ui.mystery.hide();
    }
  }

  /** La cadena sale de la ficha, agarra al otro y lo trae jalando hasta la casilla. */
  async hook(p, e, next) {
    const B = this.board;
    const victim = this.players[e.target];
    this.ui.aim.hide();
    this.setReticle(e.target);
    this.focus = victim.pawn.group;
    const stunned = victim.frozen > 0;
    this.ui.toast(e.effect === 'bat' ? '⛓️ ¡VEN AQUÍ… 🏏' : '⛓️ ¡VEN AQUÍ!', `${esc(p.name)} → ${esc(victim.name)}${stunned ? ' 💫' : ''}`);
    await wait(0.7);
    this.setReticle(null);

    // cadena: eslabones (aros) de la mano del que la lanza hasta la punta (un gancho)
    const steel = new THREE.MeshStandardMaterial({ color: 0xb8bec9, metalness: 0.85, roughness: 0.3 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x5b4636, metalness: 0.3, roughness: 0.6 });
    const chain = new THREE.Group();
    const linkGeo = new THREE.TorusGeometry(0.07, 0.022, 6, 12);
    const tip = new THREE.Group();
    const blade = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.32, 4), steel);
    blade.rotation.x = Math.PI / 2;
    blade.position.z = 0.16;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.02, 6, 12), dark);
    tip.add(blade, ring);
    this.scene.add(chain, tip);
    const links = [];
    const handAt = () => p.pawn.position.clone().add(new THREE.Vector3(0, p.pawn.worldHeight * 0.7, 0));
    const grabAt = () => victim.pawn.position.clone().add(new THREE.Vector3(0, victim.pawn.worldHeight * 0.55, 0));
    const lay = (a, b) => {
      const d = b.clone().sub(a);
      const len = d.length();
      const n = Math.max(1, Math.round(len / 0.12));
      while (links.length < n) { const l = new THREE.Mesh(linkGeo, steel); chain.add(l); links.push(l); }
      links.forEach((l, k) => {
        l.visible = k < n;
        if (k >= n) return;
        const t = (k + 0.5) / n;
        l.position.copy(a).addScaledVector(d, t);
        l.position.y += Math.sin(Math.PI * t) * Math.min(0.6, len * 0.06);   // la cadena se curva un poco
        l.lookAt(b);
        if (k % 2) l.rotateZ(Math.PI / 2);   // eslabones alternados
      });
      tip.position.copy(b);
      tip.lookAt(b.clone().add(d.normalize()));
    };

    // 1) sale disparada
    sfx.fly();
    const A = handAt();
    await tween(0.35 + A.distanceTo(grabAt()) * 0.02, k => lay(A, A.clone().lerp(grabAt(), k)));
    sfx.clash();
    this.burst(grabAt(), 0xd7dce6, 0.6);
    victim.pawn.knock?.();
    await wait(0.35);

    // 2) ¡ven aquí!: lo jala hasta la casilla
    this.layoutCell(e.from, false, victim);
    const dest = B.cellPosition(e.to).add(new THREE.Vector3(0.25, 0, 0.25));
    const start = victim.pawn.position.clone();
    this.focus = victim.pawn.group;
    sfx.fly();
    await tween(0.55 + start.distanceTo(dest) * 0.025, (k, t) => {
      const pos = start.clone().lerp(dest, t);
      pos.y += Math.sin(Math.PI * t) * Math.min(2.2, 0.6 + start.distanceTo(dest) * 0.08);
      victim.pawn.position.copy(pos);
      lay(handAt(), grabAt());
    });
    victim.pos = e.to;
    this.scene.remove(chain, tip);
    linkGeo.dispose();
    blade.geometry.dispose();
    ring.geometry.dispose();
    steel.dispose();
    dark.dispose();
    if (e.iceBreak) await this.breakIce(victim);
    if (e.effect === 'bat') { await this.batSwing(p, victim, e); return; }
    sfx.land();
    B.flashTile(e.to, 0x9aa3b5);
    this.ui.log(`⛓️ ${this.name(e.p)} se trajo a ${this.name(e.target)} de la casilla ${e.from} a la <b>${e.to}</b>${stunned ? ' (aunque estaba aturdido 💫)' : ''}`);
    this.refresh();
    this.focus = p.pawn.group;
    await wait(0.3);
    await this.layoutCell(e.to);   // los dos juntos en la casilla (si hay duelo, viene enseguida)
  }

  /** ¡Batazo! 🏏: aparece un bate en la mano, se echa para atrás, ¡pum! y el otro sale volando hacia atrás. */
  async batSwing(p, victim, e) {
    const B = this.board;
    const wood = new THREE.MeshStandardMaterial({ color: 0xc98f55, roughness: 0.5 });
    const grip = new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.85 });
    const geos = [
      new THREE.CylinderGeometry(0.032, 0.038, 0.34, 10),   // mango
      new THREE.SphereGeometry(0.05, 10, 8),                // perilla
      new THREE.CylinderGeometry(0.095, 0.04, 0.72, 16),    // cuerpo del bate
      new THREE.SphereGeometry(0.095, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),   // punta redonda
    ];
    const bat = new THREE.Group();   // eje +Y = a lo largo del bate; el origen es la mano
    const handle = new THREE.Mesh(geos[0], grip); handle.position.y = 0.1;
    const knob = new THREE.Mesh(geos[1], grip); knob.position.y = -0.07;
    const barrel = new THREE.Mesh(geos[2], wood); barrel.position.y = 0.27 + 0.36;
    const tipCap = new THREE.Mesh(geos[3], wood); tipCap.position.y = 0.99;
    [handle, barrel, tipCap].forEach(m => { m.castShadow = true; });
    bat.add(handle, knob, barrel, tipCap);
    bat.rotation.z = -Math.PI / 2 + 0.25;   // acostado, apuntando a +X y un poquito hacia arriba
    const yaw = new THREE.Group();          // gira alrededor de la ficha que batea
    yaw.add(bat);
    this.scene.add(yaw);

    const hand = p.pawn.position.clone().add(new THREE.Vector3(0, p.pawn.worldHeight * 0.6, 0));
    yaw.position.copy(hand);
    const d = victim.pawn.position.clone().sub(p.pawn.position);
    const hitYaw = Math.atan2(-d.z, d.x);   // donde el bate apunta hacia el otro
    const backYaw = hitYaw + 2.4;
    yaw.rotation.y = backYaw;
    this.focus = p.pawn.group;

    // aparece el bate y se echa para atrás
    sfx.pop();
    await tween(0.3, k => { bat.scale.setScalar(Math.max(0.01, k)); yaw.rotation.y = backYaw + 0.5 * k; }, ease.outBack);
    await wait(0.25);
    // ¡swing!
    sfx.fly();
    await tween(0.18, k => { yaw.rotation.y = backYaw + 0.5 - (2.9 * k); }, t => t * t * t);
    sfx.bat();
    this.burst(victim.pawn.position.clone().add(new THREE.Vector3(0, victim.pawn.worldHeight * 0.5, 0)), 0xffe08a, 0.9);
    this.ui.toast('🏏 ¡BATAZO!', `¡${esc(victim.name)} sale volando ${e.back} casillas para atrás!`);
    // sigue el swing mientras el otro sale volando
    const follow = tween(0.25, k => { yaw.rotation.y = hitYaw - 0.5 - 0.9 * k; }, ease.outCubic);
    this.layoutCell(e.to, false, victim);
    const dest = e.batTo === 0 ? B.cellPosition(0).add(startSlot(victim.index)) : B.cellPosition(e.batTo);
    this.focus = victim.pawn.group;
    await victim.pawn.launchTo(dest);
    await follow;
    this.scene.remove(yaw);
    geos.forEach(g => g.dispose());
    wood.dispose();
    grip.dispose();

    victim.pos = e.batTo;
    sfx.thud();
    B.flashTile(e.batTo, 0xff8080);
    const lobby = e.batTo === 0 ? ` · ¡${palLobby(e.target + e.back)}!` : '';
    this.ui.log(`🏏 ${this.name(e.p)} se trajo a ${this.name(e.target)} y le dio un batazo: de la casilla ${e.to} sale volando a la <b>${e.batTo || 'salida'}</b> (−${e.back})${lobby}`);
    if (lobby) {
      this.ui.toast(`🏠 ¡${palLobby(e.target + e.back)}!`, this.name(e.target));
      await wait(1);
    }
    if (e.resisted) {
      // 10%: no queda aturdido
      this.ui.toast(`💪 ${esc(victim.name)} voló ${e.back} casillas, pero lo resistió como todo un campeón`);
      this.ui.log(`💪 ${this.name(e.target)} voló ${e.back} casillas, pero lo resistió como todo un campeón`);
      sfx.stake();
      await victim.pawn.squash?.();
      await wait(1.2);
    } else if (e.turns) {
      victim.frozen = Math.max(victim.frozen || 0, e.turns);
      victim.frozenKind = 'stun';
      victim.pawn.setFrozen(false);
      victim.pawn.setStunned(true);
      await victim.pawn.knock();
      this.ui.toast(`💫 ¡${esc(victim.name)} quedó aturdido!`, `No se podrá mover por ${e.turns} turno${e.turns === 1 ? '' : 's'}`);
      this.ui.log(`💫 ${this.name(e.target)} quedó aturdido por el batazo: ${e.turns} turno${e.turns === 1 ? '' : 's'}`);
      await wait(0.9);
    }
    this.refresh();
    await wait(0.3);
    await Promise.all([this.layoutCell(e.to), this.layoutCell(e.batTo)]);
    this.focus = p.pawn.group;
  }

  /** 🧊💥 El hielo de un congelado se rompe (ya no está congelado; enseguida viene el batazo). */
  async breakIce(victim) {
    victim.frozen = 0;
    victim.frozenKind = null;
    victim.pawn.setFrozen(false);
    sfx.clash();
    this.burst(victim.pawn.position.clone().add(new THREE.Vector3(0, victim.pawn.worldHeight * 0.5, 0)), 0xbfe9ff, 0.9);
    this.ui.toast(`🧊💥 ¡Se rompe el hielo de ${esc(victim.name)}!`, 'Ya no está congelado… pero se lleva el batazo');
    this.ui.log(`🧊💥 Se rompió el hielo de ${esc(victim.name)}: ya no está congelado, pero se lleva el batazo`);
    this.refresh();
    await wait(1);
  }

  /** 🏏 Batazo sin cadena: el duelo de Batazo, o "se pasa de Brga" cuando no pudo haber duelo. */
  async batNoChain(p, e) {
    const victim = this.players[e.target];
    this.focus = p.pawn.group;
    if (e.reason === 'hook') {
      // se lo trajo con la cadena, pero estaba aturdido: no hay duelo… y le toca batazo
      this.ui.toast(`💫 ${esc(victim.name)} está aturdido…`, `…pero ${esc(p.name)} decide pasarse de lanza y le da un batazo alv 🏏`, { ms: 3200 });
      this.ui.log(`🏏 ${this.name(e.target)} está aturdido, pero ${this.name(e.p)} decide pasarse de lanza y le da un batazo alv`);
      await wait(2.2);
    } else if (e.reason === 'noDuel') {
      const state = e.iceBreak ? 'congelado' : 'aturdido';
      this.ui.toast(`${e.iceBreak ? '❄️' : '💫'} ${esc(victim.name)} está ${state}, por lo que no puede haber duelo…`,
        `…pero ${esc(p.name)} decide pasarse de Brga y le da un batazo 🏏`, { ms: 3200 });
      this.ui.log(`🏏 ${this.name(e.target)} está ${state}, por lo que no puede haber duelo… pero ${this.name(e.p)} decide pasarse de Brga y le da un batazo`);
      await wait(2.2);
    } else {
      this.ui.toast(`🏏 ¡${esc(p.name)} le da un batazo a ${esc(victim.name)}!`, 'Así se cobra el duelo');
      await wait(1);
    }
    if (e.iceBreak) await this.breakIce(victim);
    await this.batSwing(p, victim, e);
  }

  /** Se eligió a quién dispararle: la mira se fija en su ficha y ¡fuego! */
  async cannonShot(p, e) {
    this.ui.aim.hide();
    const victim = this.players[e.target];
    if (this.reticle?.i !== e.target) this.setReticle(e.target);
    this.focus = victim.pawn.group;
    this.ui.toast(`🎯 ¡${esc(p.name)} apunta a ${esc(victim.name)}!`);
    sfx.stake();
    await wait(1.2);
    await this.fireAt(p, e, '🎯 ¡En el blanco!');
    this.ui.log(`🎯 ${this.name(e.p)} eligió dispararle a ${this.name(e.target)}`);
  }

  /* ---------- Bomba con cables 💣 ---------- */
  async bombFound(p, e) {
    this.focus = p.pawn.group;
    this.board.flashTile(e.at, 0xff3b1f);
    sfx.mystery();
    this.ui.toast('💣 ¡Oh no, una bomba se escondía aquí!', `Corta ${e.need} cable${e.need === 1 ? '' : 's'} bueno${e.need === 1 ? '' : 's'} para desactivarla`);
    this.ui.log(`💣 ¡Oh no! Una bomba se escondía en la casilla ${e.at}: tiene ${e.wires} cables y hay que cortar ${e.need}`);
    this.ui.wires.open(p, { wires: e.wires, need: e.need, cut: [], canChoose: false, isCpu: p.cpu || !e.ask });
    await wait(1.1);
  }

  wiresAwait(p, e) {
    this.ui.setTurn(p, false);
    this.focus = p.pawn.group;
    this.ui.wires.open(p, {
      wires: e.wires, need: e.need, cut: e.cut.map(c => ({ ...c })),
      canChoose: this.canAct(e.p), isCpu: p.cpu,
      onCut: wire => this.onRobotChoose?.({ wire }),
    });
  }

  async wireCut(p, e) {
    if (!this.ui.wires.opts) await this.bombFound(p, { ...e, at: p.pos, wires: 5, need: 1 });
    sfx.tick();
    this.ui.wires.cut(e.wire, e.ok, e.left);
    await wait(e.ok ? 0.6 : 0.3);
    if (!e.ok) {
      this.ui.wires.boom();
      sfx.boom();
      await wait(1.1);
      this.ui.wires.hide();
    }
  }

  async bombDefused(p, e, next) {
    this.ui.wires.defused();
    sfx.stake();
    this.ui.toast('✅ ¡Bomba desactivada!', `${esc(p.name)} cortó los cables correctos`);
    this.ui.log(`✅ ${this.name(e.p)} desactivó la bomba de la casilla ${e.at}`);
    this.board.flashTile(e.at, 0x3ecf6e);
    await wait(1.3);
    this.ui.wires.hide();
    const special = next && next.p === e.p && CHAINED.includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /* ---------- Cohete 🚀 ---------- */
  async rocket(p, e, next) {
    const B = this.board;
    const name = this.name(e.p);
    this.focus = p.pawn.group;
    B.flashTile(e.at, 0xffd166);
    sfx.mystery();
    const zones = e.zones || [{ size: e.size, x0: e.x0, y0: e.y0, cells: e.cells }];
    const n = zones.length;
    const misiles = `${n} misil${n === 1 ? '' : 'es'}`;

    // ruleta: al azar (con la ruleta de países), dirigidos o ¡UPS!
    if (e.mode) {
      this.ui.mystery.show(p, { title: '🚀 ¡COHETE! 🚀', who: 'tiene el botón rojo', label: 'Lanzamiento', icon: '🚀', theme: 'cannon' });
      await this.ui.mystery.spin(e.mode, ROCKET_MODES, 8);
      if (e.mode === 'random') {
        const labels = ROCKET_COUNTRIES.map(c => `${c.flag} ${c.name} · ${c.count} misil${c.count === 1 ? '' : 'es'}`);
        await this.ui.mystery.pick(labels, labels[e.country]);
        this.ui.mystery.result(`${ROCKET_COUNTRIES[e.country].flag} ¡${misiles} a cualquier parte!`);
      } else if (e.mode === 'guided') {
        this.ui.mystery.result('🎯 Muy bien todos.... vámonos a la chingada');
      } else {
        this.ui.mystery.result(`😬 UPS… ¡${misiles}!`);
      }
      await wait(1.4);
      this.ui.mystery.hide();
    }
    if (e.mode === 'guided') {
      const who = zones.filter(z => z.target != null).map(z => esc(this.players[z.target].name)).join(', ');
      this.ui.toast('🎯 Muy bien todos.... vámonos a la chingada', `${misiles} dirigido${n === 1 ? '' : 's'}: ${who}`);
      this.ui.log(`🎯 ${name}: «Muy bien todos.... vámonos a la chingada» · ${misiles} dirigido${n === 1 ? '' : 's'} a ${zones.filter(z => z.target != null).map(z => this.name(z.target)).join(', ')}`);
    } else if (e.mode === 'oops') {
      this.ui.toast('😬 ¡UPS!', `¡Se le fueron ${misiles}!`);
      this.ui.log(`😬 ¡UPS! A ${name} se le fueron ${misiles}`);
    } else {
      const c = e.mode === 'random' ? `${ROCKET_COUNTRIES[e.country].flag} ` : '';
      this.ui.toast(`🚀 ¡Cohete${n === 1 ? '' : 's'}!`, n === 1 ? `Va a caer en una zona de ${zones[0].size}×${zones[0].size}` : `${c}¡${misiles} en el aire!`);
      this.ui.log(`🚀 ${name} lanzó ${c}${misiles}`);
    }
    await wait(0.8);

    // despegan uno tras otro
    const from = B.rocketBase(e.at);
    B.rocketVisible(e.at, false);
    const marks = [];
    await Promise.all(zones.map((z, i) => wait(i * 0.45).then(() => this.flyRocket(from, z, i === 0, marks))));

    if (e.hits.length) {
      await Promise.all(e.hits.map(h => {
        const v = this.players[h.p];
        v.frozen = Math.max(v.frozen || 0, h.turns);
        v.frozenKind = 'stun';
        v.pawn.setFrozen(false);
        v.pawn.setStunned(true);
        return v.pawn.knock();
      }));
      sfx.thud();
      const list = e.hits.map(h => `${esc(this.players[h.p].name)}: ${h.turns} turno${h.turns === 1 ? '' : 's'}`).join(' · ');
      this.ui.toast(`💫 ¡Aturdido${e.hits.length === 1 ? '' : 's'} por ${n === 1 ? 'el cohete' : 'los misiles'}!`, list);
      this.ui.log(`🚀💫 ${n === 1 ? 'El cohete' : 'Los misiles'} de ${name} aturdi${n === 1 ? 'ó' : 'eron'} a ${e.hits.map(h => `${this.name(h.p)} (${h.turns})`).join(', ')}`);
    } else {
      this.ui.toast(`💨 ¡${n === 1 ? 'El cohete no' : 'Ningún misil'} le dio a nadie!`);
      this.ui.log(`🚀 ${n === 1 ? 'El cohete' : 'Ningún misil'} de ${name} ${n === 1 ? 'no ' : ''}le dio a nadie`);
    }
    this.refresh();
    await tween(0.5, k => { marks.forEach(m => { m.material.opacity = 0.55 * (1 - k); }); });
    marks.forEach(m => { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); });
    B.rocketVisible(e.at, true);
    this.focus = p.pawn.group;
    await wait(0.3);
    const special = next && next.p === e.p && CHAINED.includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /** Un misil: marca su zona en rojo, despega desde `from`, vuela en parábola y ¡BOOM! */
  async flyRocket(from, z, follow, marks) {
    const B = this.board;
    const c = (z.size - 1) / 2;
    const center = B.gridPoint(z.x0 + c, z.y0 + c);
    const zone = new THREE.Mesh(
      new THREE.PlaneGeometry(z.size * CELL_SIZE, z.size * CELL_SIZE),
      new THREE.MeshBasicMaterial({ color: 0xff2b1f, transparent: true, opacity: 0.3, depthWrite: false })
    );
    zone.rotation.x = -Math.PI / 2;
    zone.position.copy(center).setY(center.y + 0.05);
    zone.renderOrder = 5;
    this.scene.add(zone);
    marks.push(zone);

    const rocket = Board.makeRocket();
    rocket.position.copy(from);
    this.scene.add(rocket);
    if (follow) this.focus = rocket;
    sfx.fly();
    const up = from.clone().setY(from.y + 3.2);
    const peak = new THREE.Vector3((up.x + center.x) / 2, Math.max(7, up.distanceTo(center) * 0.45 + 5), (up.z + center.z) / 2);
    const bez = (a, b, d, t) => a.clone().multiplyScalar((1 - t) ** 2).add(b.clone().multiplyScalar(2 * t * (1 - t))).add(d.clone().multiplyScalar(t * t));
    await tween(0.7, (k, t) => {
      rocket.position.lerpVectors(from, up, k);
      zone.material.opacity = 0.15 + Math.abs(Math.sin(t * 9)) * 0.3;
    }, x => x * x);
    const dist = up.distanceTo(center);
    await tween(1 + dist * 0.035, (k, t) => {
      const pos = bez(up, peak, center, t);
      const ahead = bez(up, peak, center, Math.min(1, t + 0.02));
      rocket.position.copy(pos);
      if (ahead.distanceToSquared(pos) > 1e-6) {
        rocket.lookAt(ahead);
        rocket.rotateX(Math.PI / 2);   // el modelo apunta hacia +y
      }
      zone.material.opacity = 0.15 + Math.abs(Math.sin(t * 14)) * 0.35;
    });
    this.scene.remove(rocket);

    // ¡BOOM!
    sfx.boom();
    if (follow) this.focus = zone;
    zone.material.opacity = 0.55;
    z.cells.forEach(n => B.flashTile(n, 0xff3b1f));
    const bursts = [this.burst(center.clone().setY(center.y + 0.3), 0xff6a1f, 1 + z.size * 0.45, true), this.mushroom(center, z.size)];
    for (let k = 0; k < Math.min(4, z.cells.length); k++) {
      const n = z.cells[Math.floor(Math.random() * z.cells.length)];
      bursts.push(wait(0.12 * (k + 1)).then(() => this.burst(B.cellPosition(n).add(new THREE.Vector3(0, 0.3, 0)), 0xffb347, 0.8)));
    }
    await Promise.all(bursts);
  }

  /**
   * 🍄 Hongo atómico de un misil: bola de fuego, columna que sube, la nube en forma de hongo
   * (con su anillo) que pasa de fuego a humo, y una onda expansiva en el piso.
   */
  mushroom(center, size) {
    const s = 0.3 + size * 0.18;   // tamaño según la zona (2×2 a 5×5)
    const parts = [];
    // con luz y sombra para que se vea el volumen; el brillo (emissive) es el fuego y se apaga al volverse humo
    const mat = (color, opacity) => new THREE.MeshStandardMaterial({
      color, emissive: 0xff7a1a, emissiveIntensity: 1, roughness: 1, metalness: 0, transparent: true, opacity, depthWrite: false,
    });
    const add = (geo, m, parent = this.scene) => {
      const o = new THREE.Mesh(geo, m);
      o.renderOrder = 6;
      o.frustumCulled = false;
      parent.add(o);
      parts.push(o);
      return o;
    };
    const sphere = new THREE.SphereGeometry(1, 20, 14);
    const base = center.clone();
    const smoke = new THREE.Color(0x8a7d72), dark = new THREE.Color(0x4a403a), orange = new THREE.Color(0xff9a3c);
    // bola de fuego y onda expansiva en el piso
    const ball = add(sphere, mat(0xffd27a, 1));
    ball.position.copy(base);
    const wave = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48),
      new THREE.MeshBasicMaterial({ color: 0xfff1c4, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
    wave.rotation.x = -Math.PI / 2;
    wave.position.copy(base).setY(base.y + 0.04);
    wave.frustumCulled = false;
    this.scene.add(wave);
    parts.push(wave);
    // columna
    const stemMat = mat(0xff8a1f, 0.95);
    const stem = add(new THREE.CylinderGeometry(0.45, 0.8, 1, 16, 1, true), stemMat);
    // la nube: varias bolas (una al centro y seis alrededor) para que se vea esponjada
    const capMat = mat(0xffb347, 0.95);
    const cap = new THREE.Group();
    this.scene.add(cap);
    add(sphere, capMat, cap).scale.set(1, 0.7, 1);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const puff = add(sphere, capMat, cap);
      puff.position.set(Math.cos(a) * 0.75, (k % 2 ? 0.1 : -0.12), Math.sin(a) * 0.75);
      puff.scale.setScalar(0.62);
    }
    const ringMat = mat(0xff6a1f, 0.9);
    const ring = add(new THREE.TorusGeometry(1.05, 0.3, 10, 28), ringMat);
    ring.rotation.x = Math.PI / 2;
    const H = 1.7 * s;   // altura de la columna
    return tween(2.6, (e, t) => {
      const w = Math.min(1, t / 0.45);
      wave.scale.setScalar(0.2 + w * 3 * s);
      wave.material.opacity = 0.8 * (1 - w);
      const f = Math.min(1, t / 0.25);
      ball.scale.setScalar(0.2 * s + f * 0.6 * s);
      ball.position.copy(base).setY(base.y + 0.25 * s + t * 0.5 * s);
      ball.material.opacity = Math.max(0, 1 - t * 2.4);
      // la columna sube y el hongo crece arriba
      const rise = 1 - Math.pow(1 - Math.min(1, t / 0.6), 3);
      const top = H * rise;
      stem.scale.set(0.38 * s, Math.max(0.01, top), 0.38 * s);
      stem.position.copy(base).setY(base.y + top / 2);
      const grow = 0.3 + 0.7 * Math.min(1, t / 0.7);
      cap.scale.set(0.95 * s * grow, 0.8 * s * grow, 0.95 * s * grow);
      cap.position.copy(base).setY(base.y + top + 0.25 * s);
      cap.rotation.y = t * 0.8;
      ring.scale.setScalar(0.9 * s * grow);
      ring.position.copy(base).setY(base.y + top - 0.1 * s);
      // de fuego a humo, y al final se desvanece
      const c = Math.min(1, Math.max(0, (t - 0.2) / 0.5));
      const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
      stemMat.color.copy(orange).lerp(dark, c);
      capMat.color.copy(orange).lerp(smoke, c);
      ringMat.color.copy(orange).lerp(dark, c);
      [stemMat, capMat, ringMat].forEach(m => { m.emissiveIntensity = 1.1 * (1 - c); m.opacity = 0.95 * fade; });
    }).then(() => {
      this.scene.remove(cap, wave);
      parts.forEach(o => { o.parent?.remove(o); o.material.dispose(); });
      sphere.dispose();
      stem.geometry.dispose();
      ring.geometry.dispose();
      wave.geometry.dispose();
    });
  }

  /** Cañón: ruleta de disparo y luego la animación del que salió. */
  async cannon(p, e, next) {
    const B = this.board;
    const name = this.name(e.p);
    this.focus = p.pawn.group;
    this.ui.log(`💣 ${name} cayó en un cañón…`);
    B.flashTile(e.at, 0xff9f5a);
    sfx.mystery();
    this.ui.mystery.show(p, { title: '💣 ¡CAÑÓN! 💣', who: 'cayó en un cañón', label: 'Disparo', icon: '💣', theme: 'cannon' });
    await this.ui.mystery.spin(e.mode, CANNON_MODES, 10);

    // ---- tú eliges a quién dispararle (el panel de la mira llega con el 'await') ----
    if (e.mode === 'aim') {
      this.ui.mystery.result(`🎯 ¡${esc(p.name)} elige a quién dispararle!`);
      await wait(1.2);
      this.ui.mystery.hide();
      this.ui.log(`🎯 El cañón de ${name}: ¡tú eliges a quién dispararle!`);
      return;
    }

    if (e.mode === 'launch') {
      const rival = this.players[e.target];
      this.ui.mystery.result(`🎯 ¡Directo a ${rival.name}!`);
      await wait(1.3);
      this.ui.mystery.hide();
      const target = B.cellPosition(e.to);
      await B.cannonAim(e.at, target);
      this.layoutCell(e.at, false, p);
      await p.pawn.hopTo(B.cannonMuzzle(e.at), 0.3, 0.45);
      await wait(0.2);
      sfx.boom();
      B.cannonRecoil(e.at);
      await p.pawn.launchTo(target);
      sfx.land();
      B.cannonReset(e.at);
      p.pos = e.to;
      B.flashTile(e.to, 0xff9f5a);
      this.refresh();
      this.ui.toast(`🎯 ¡PUM! Directo a ${esc(rival.name)}`, '¡Se arma el duelo!');
      this.ui.log(`🎯 El cañón disparó a ${name} hasta la casilla de ${this.name(e.target)} (<b>${e.to}</b>)`);
      const special = next && next.p === e.p && CHAINED.includes(next.t);
      if (!special) await this.layoutCell(p.pos);
      return;
    }

    // ---- bala directa a un jugador ----
    if (e.mode === 'shoot') {
      const victim = this.players[e.target];
      this.ui.mystery.result(`💥 ¡Apunta a ${victim.name}!`);
      await wait(1.2);
      this.ui.mystery.hide();
      await this.fireAt(p, e, '💥 ¡Bala directa!');
      this.ui.log(`💥 El cañón de ${name} le disparó a ${this.name(e.target)}`);
      return;
    }

    // ---- bala de cañón que rebota ----
    this.ui.mystery.result('💣 ¡Fuego!');
    await wait(1);
    this.ui.mystery.hide();
    const first = B.cellPosition(e.bounces[0]);
    await B.cannonAim(e.at, first);
    const ball = makeBall();
    ball.position.copy(B.cannonMuzzle(e.at));
    this.scene.add(ball);
    sfx.boom();
    B.cannonRecoil(e.at);
    this.focus = ball;
    let from = ball.position.clone();
    for (let k = 0; k < e.bounces.length; k++) {
      const to = B.cellPosition(e.bounces[k]).add(new THREE.Vector3(0, 0.17, 0));
      const h = Math.max(0.9, 3 - k * 0.45);
      const start = from.clone();
      await tweenArc(0.75 - k * 0.06, ball, start, to, h);
      sfx.thud();
      B.flashTile(e.bounces[k], k === e.bounces.length - 1 ? 0xff3b3b : 0xff9f5a);
      from = to;
    }
    B.cannonReset(e.at);

    if (e.hit.length) {
      await this.stunHit(e.hit, e.turns, ball.position.clone(), '💣 ¡La bala le pegó!');
      this.ui.log(`💣 La bala de ${name} le pegó en la casilla ${e.bounces.at(-1)}`);
    } else {
      this.ui.toast('💨 ¡Falló!', 'La bala no le pegó a nadie');
      this.ui.log(`💣 La bala de ${name} rebotó ${e.bounces.length} veces y no le pegó a nadie`);
    }
    this.refresh();
    await tween(0.4, t => { ball.scale.setScalar(1 - t); });
    this.scene.remove(ball);
    ball.geometry.dispose();
    this.focus = p.pawn.group;
    await wait(0.4);
  }

  /** Una bala le pega a uno o más jugadores: destello, se tambalean y quedan aturdidos. */
  async stunHit(indices, turns, where, subtitle) {
    await this.burst(where, 0xffb347, 0.7);
    const names = indices.map(i => this.players[i].name);
    await Promise.all(indices.map(i => {
      const v = this.players[i];
      v.frozen = Math.max(v.frozen || 0, turns);
      v.frozenKind = 'stun';
      v.pawn.setFrozen(false);
      v.pawn.setStunned(true);
      return v.pawn.knock();
    }));
    sfx.thud();
    const who = names.length === 1 ? `${names[0]} está aturdido` : `${names.join(' y ')} están aturdidos`;
    const msg = `💫 ¡${who} y no se podrá${names.length === 1 ? '' : 'n'} mover por ${turns} turnos!`;
    this.ui.toast(esc(msg), subtitle);
    this.ui.log(`<b>${esc(msg)}</b>`);
    this.refresh();
    await wait(0.6);
  }

  /** Destello que crece y se desvanece (impacto o explosión). */
  burst(pos, color, size = 1, smoke = false) {
    const parts = [];
    const mk = (c, r, opacity) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(r, 18, 12),
        new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity, depthWrite: false })
      );
      m.position.copy(pos);
      this.scene.add(m);
      parts.push(m);
      return m;
    };
    const core = mk(0xfff3c4, 0.18 * size, 1);
    const fire = mk(color, 0.3 * size, 0.85);
    const puff = smoke ? mk(0x555555, 0.35 * size, 0.55) : null;
    return tween(0.7, (e, t) => {
      core.scale.setScalar(1 + t * 3);
      core.material.opacity = 1 - t;
      fire.scale.setScalar(1 + t * 4.5);
      fire.material.opacity = 0.85 * (1 - t);
      if (puff) {
        puff.scale.setScalar(1 + t * 6);
        puff.position.y = pos.y + t * 0.9;
        puff.material.opacity = 0.55 * (1 - t);
      }
    }).then(() => parts.forEach(m => { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); }));
  }

  /** Bomba escondida: ¡explota!, lanza a la ficha de 1 a 3 casillas y queda aturdida. */
  async bomb(p, e, next) {
    const B = this.board;
    this.focus = p.pawn.group;
    this.ui.toast('💥 ¡BOOM! ¡Explotó la bomba!');
    await wait(0.3);
    const here = B.cellPosition(e.at).add(new THREE.Vector3(0, 0.25, 0));
    sfx.boom();
    B.flashTile(e.at, 0xff3b1f);
    this.burst(here, 0xff6a1f, 1.6, true);
    this.layoutCell(e.at, false, p);
    // sale volando en parábola, girando, directo a donde va a caer (y los que estaban ahí también)
    const also = e.also || [];
    p.pos = e.path[e.path.length - 1];
    also.forEach(a => { this.players[a.p].pos = a.to; });
    const flights = [p.pawn.launchTo(B.cellPosition(p.pos))];
    also.forEach(a => flights.push(this.players[a.p].pawn.launchTo(
      B.cellPosition(a.to).add(a.to === p.pos ? new THREE.Vector3(0.22, 0, 0.22) : new THREE.Vector3()))));
    await Promise.all(flights);
    sfx.land();
    B.flashTile(p.pos, 0xffb347);
    const stunNow = (q, turns) => {
      if (!(turns > 0)) return q.pawn.knock?.();   // salió volando pero no quedó aturdido
      q.frozen = Math.max(q.frozen || 0, turns);
      q.frozenKind = 'stun';
      q.pawn.setFrozen(false);
      q.pawn.setStunned(true);
      return q.pawn.knock();
    };
    await Promise.all([stunNow(p, e.turns), ...also.map(a => stunNow(this.players[a.p], a.turns))]);
    if (also.length) {
      const list = also.map(a => `${esc(this.players[a.p].name)}: ${a.turns ? `${a.turns} turnos` : 'se salvó'}`).join(' · ');
      this.ui.toast('💥 ¡La explosión también los alcanzó!', list);
      this.ui.log(`💥 La bomba también lanzó a ${also.map(a => `${this.name(a.p)} (a la ${a.to}, aturdido ${a.turns})`).join(', ')}`);
      new Set(also.map(a => a.to)).forEach(c => { if (c !== p.pos) this.layoutCell(c); });
      await wait(1.2);
    }
    const msg = e.turns ? `💫 ¡${p.name} está aturdido y no se podrá mover por ${e.turns} turnos!` : `😅 ${p.name} salió volando… ¡pero no quedó aturdido!`;
    this.ui.toast(esc(msg), `${FROG_DIRS[e.dir].arrow} ${e.jumps} · cae en la ${p.pos}`);
    this.ui.log(`💥 La bomba lanzó a ${this.name(e.p)} hasta la casilla <b>${p.pos}</b>: <b>${esc(msg)}</b>`);
    this.refresh();
    await wait(0.8);
    const special = next && next.p === e.p && CHAINED.includes(next.t);
    if (!special) await this.layoutCell(p.pos);
  }

  /* ---------- Efectos para 👥 todos (desde la caja ❓) ---------- */
  /** Cañonazo para todos: una bala a cada quien; 50% de quedar aturdido 1 turno. */
  async cannonAll(p, e) {
    this.focus = p.pawn.group;
    sfx.mystery();
    this.ui.toast('💣 ¡CAÑONAZO PARA TODOS! 💣', `${esc(p.name)} le dispara a todos`);
    await wait(1);
    const stunned = [], safe = [];
    for (const s of e.shots) {
      const v = this.players[s.target];
      const from = p.pawn.position.clone().add(new THREE.Vector3(0, p.pawn.worldHeight * 0.8, 0));
      const target = v.pawn.position.clone().add(new THREE.Vector3(0, v.pawn.worldHeight * 0.5, 0));
      const ball = makeBall();
      ball.position.copy(from);
      this.scene.add(ball);
      sfx.boom();
      this.focus = ball;
      const dist = from.distanceTo(target);
      await tweenArc(0.45 + dist * 0.04, ball, from, target, 0.6 + dist * 0.08);
      this.scene.remove(ball);
      ball.geometry.dispose();
      this.burst(target, 0xffb347, 0.6);
      sfx.thud();
      if (s.turns) {
        v.frozen = Math.max(v.frozen || 0, s.turns);
        v.frozenKind = 'stun';
        v.pawn.setFrozen(false);
        v.pawn.setStunned(true);
        stunned.push(v.name);
      } else safe.push(v.name);
      v.pawn.knock?.();
      await wait(0.25);
    }
    this.refresh();
    const sub = [stunned.length ? `💫 Aturdidos 1 turno: ${stunned.join(', ')}` : '', safe.length ? `😅 Se salvaron: ${safe.join(', ')}` : ''].filter(Boolean).join(' · ');
    this.ui.toast('💣 ¡PUM PUM PUM!', esc(sub || 'No había nadie'));
    this.ui.log(`💣 ${this.name(e.p)} le disparó a todos con el cañón: ${esc(sub || 'no había nadie')}`);
    this.focus = p.pawn.group;
    await wait(1.4);
  }

  /** ¡Ven aquí! para todos: se los trae uno por uno y a todos les da un batazo. */
  async hookAll(p, e) {
    this.focus = p.pawn.group;
    sfx.mystery();
    this.ui.toast('⛓️ ¡VEN AQUÍ TODOS! 🏏', `${esc(p.name)} se los trae a todos… y los batea`);
    this.ui.log(`⛓️ ${this.name(e.p)}: ¡Ven aquí todos! A todos les toca batazo`);
    await wait(1.1);
    if (!e.hits.length) {
      this.ui.toast('⛓️ No hay a quién traerse', 'Todos siguen en la salida');
      await wait(1);
      return;
    }
    for (const h of e.hits) {
      await this.hook(p, { p: e.p, target: h.target, from: h.from, to: e.at, effect: 'bat', batTo: h.batTo, back: h.back, turns: h.turns, resisted: false, iceBreak: h.iceBreak });
      if (!h.turns) {
        this.ui.toast(`😅 ${esc(this.players[h.target].name)} no quedó aturdido`);
        await wait(0.6);
      }
    }
  }

  /* ---------- Casa bolera 🎳 ---------- */
  /** Panel para elegir hacia dónde tirar la bola (o al azar), con la línea iluminada en el tablero. */
  bowlAwait(p, e) {
    const canChoose = this.canAct(e.p);
    this.ui.setTurn(p, false);
    this.focus = p.pawn.group;
    const all = e.mode === 'all';
    this.ui.robot.open(p, {
      bowl: true, all, canChoose, isCpu: p.cpu,
      onPreview: dir => {
        const line = bowlLine(this.board.layout, e.at, dir);
        this.board.showPreview(line);
        const arrow = FROG_DIRS[dir].arrow;
        if (!line.length) return { text: `${arrow} Ahí está la orilla: elige otra dirección` };
        if (all) return { text: `${arrow} ${line.length} casilla${line.length === 1 ? '' : 's'} · caben ${Math.min(line.length, this.players.length - 1)} en fila` };
        const hit = this.players.filter(o => o.index !== e.p && line.includes(o.pos)).map(o => o.name);
        return { text: `${arrow} ${line.length} casilla${line.length === 1 ? '' : 's'} · ${hit.length ? `pasa por ${hit.join(', ')}` : 'no hay nadie en esa línea'}` };
      },
      onChoose: c => this.onRobotChoose?.(c.rand ? { rand: true } : { dir: c.dir }),
    });
  }

  /** La bola rueda en línea recta: el que la esquiva se hace a un lado; al que le pega… ¡CHUSA! */
  async bowlRoll(p, e) {
    const B = this.board;
    this.ui.robot.hide();
    B.clearPreview();
    this.focus = p.pawn.group;
    const arrow = FROG_DIRS[e.dir].arrow;
    if (!e.line.length) {
      this.ui.toast('🎳 La bola no tiene por dónde ir');
      await wait(1);
      return;
    }
    if (e.lineup?.length) {
      this.ui.toast('🎳 ¡Todos a la fila!', `${esc(p.name)} los acomoda ${arrow}`);
      this.ui.log(`🎳 ${this.name(e.p)} acomoda a todos en fila ${arrow}`);
      await this.applyMoves(e.lineup);
      await wait(0.4);
    }
    this.ui.toast(`🎳 ${arrow} ¡Allá va la bola!`, e.auto ? `${esc(p.name)} la tira` : `${esc(p.name)} eligió ${arrow}`);
    const ball = makeBowlingBall();
    const start = B.cellPosition(e.at).add(new THREE.Vector3(0, 0.2, 0));
    ball.position.copy(start);
    this.scene.add(ball);
    sfx.launch();
    this.focus = ball;
    const dirV = B.cellPosition(e.line[0]).sub(B.cellPosition(e.at)).setY(0).normalize();
    const axis = new THREE.Vector3(dirV.z, 0, -dirV.x);   // eje sobre el que rueda
    const flights = [];
    let from = start.clone();
    for (const c of e.line) {
      const to = B.cellPosition(c).add(new THREE.Vector3(0, 0.2, 0));
      const a = from.clone();
      await tween(0.13, (k, t) => { ball.position.lerpVectors(a, to, t); ball.rotateOnWorldAxis(axis, 0.32); });
      sfx.tick();
      from = to;
      for (const r of e.results.filter(x => x.at === c)) {
        const v = this.players[r.p];
        if (r.dodged) {
          sfx.hop();
          const side = r.to !== c ? B.cellPosition(r.to) : v.pawn.position.clone().addScaledVector(axis, 0.45);
          flights.push(v.pawn.hopTo(side, 0.3, 0.4));
          this.ui.toast(`🤸 ¡${esc(v.name)} la esquivó!`, 'Se hizo a un lado');
        } else {
          sfx.bat();
          this.burst(to.clone(), 0xffffff, 0.8);
          B.flashTile(c, 0xff8080);
          this.ui.toast('🎳 ¡CHUSA! 🎳', `🎳💥 ${esc(v.name)} sale volando ${r.path.length} casillas`, { big: true, ms: 1800 });
          flights.push(v.pawn.launchTo(B.cellPosition(r.to)));
        }
      }
    }
    // la bola se va por la canaleta
    const end = from.clone().addScaledVector(dirV, 0.8);
    const last = from.clone();
    await tween(0.3, (k, t) => { ball.position.lerpVectors(last, end, t); ball.scale.setScalar(Math.max(0.01, 1 - t)); });
    this.scene.remove(ball);
    disposeTree(ball);
    await Promise.all(flights);

    const cells = new Set([e.at, ...e.line]);
    (e.lineup || []).forEach(m => cells.add(m.from));
    const hits = [], dodged = [];
    for (const r of e.results) {
      const v = this.players[r.p];
      v.pos = r.to;
      cells.add(r.to);
      if (r.dodged) { dodged.push(v.name); continue; }
      hits.push(`${esc(v.name)} (a la ${r.to}${r.turns ? `, 💫 ${r.turns} turno${r.turns === 1 ? '' : 's'}` : ', sin aturdir'})`);
      if (r.turns) {
        v.frozen = Math.max(v.frozen || 0, r.turns);
        v.frozenKind = 'stun';
        v.pawn.setFrozen(false);
        v.pawn.setStunned(true);
        v.pawn.knock?.();
      }
    }
    sfx.land();
    this.refresh();
    const sub = [hits.length ? `¡CHUSA! a ${hits.join(', ')}` : '', dodged.length ? `🤸 La esquivó: ${esc(dodged.join(', '))}` : ''].filter(Boolean).join(' · ');
    if (!e.results.length) this.ui.toast('🎳 La bola no le pegó a nadie', 'Nadie estaba en esa línea');
    else if (!hits.length) this.ui.toast(dodged.length === 1 ? `🤸 ¡${esc(dodged[0])} la esquivó!` : '🤸 ¡La esquivaron todos!');
    this.ui.log(`🎳 ${this.name(e.p)} tiró la bola ${arrow}: ${sub || 'no le pegó a nadie'}`);
    await wait(hits.length ? 1 : 0.6);
    await Promise.all([...cells].map(c => this.layoutCell(c)));
    this.focus = p.pawn.group;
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
    const steps = e.path.length;
    if (!settings.moveAnim) {
      // sin animación de movimiento: la ficha aparece directo en su casilla
      const cell = e.path[e.path.length - 1];
      if (e.bounced) { sfx.bounce(); this.ui.toast('¡Rebote!'); }
      sfx.hop();
      p.pawn.position.copy(cell === 0 ? this.board.cellPosition(0).add(startSlot(p.index)) : this.board.cellPosition(cell));
      p.pos = cell;
      this.refresh();
      await wait(0.15);
    }
    if (steps > 1 && settings.moveAnim) p.pawn.setCounter(steps);   // casillas que faltan, encima de la ficha
    for (let k = 0; settings.moveAnim && k < e.path.length; k++) {
      const cell = e.path[k];
      if (k > 0) p.pawn.counter && p.pawn.setCounter(steps - k);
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
    p.pawn.setCounter(null);
    this.releaseHand(p.index);
    sfx.land();
    if (p.pos > 0) this.board.flashTile(p.pos);
    if (e.bounced) this.ui.log(`↩️ ${this.name(p.index)} rebotó hasta la casilla ${p.pos}`);
    if (p.pos === 0 && e.from > 0) {
      // retrocedió hasta la salida (duelo de avance y retroceso)
      const msg = palLobby(p.index + e.from);
      this.ui.toast(`🏠 ¡${msg}!`, this.name(p.index));
      this.ui.log(`🏠 ${this.name(p.index)} regresó a la salida: ¡${msg}!`);
    }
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
