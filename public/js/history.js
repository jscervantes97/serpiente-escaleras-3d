// Historial de la partida: cada movimiento de cada jugador y quién se peleó con quién.
// Se arma en el navegador con los mismos eventos que anima el Presenter (sirve igual en local y en línea).
import { MYSTERY_EVENTS, FROG_DIRS } from './config.js';

const sum = a => a.reduce((x, y) => x + y, 0);
const dice = v => (v.length > 1 ? `${v.join(' + ')} = ${sum(v)}` : String(v[0]));
const cell = n => (n === 0 ? 'la salida' : `la ${n}`);

export class MatchHistory {
  /** players: [{ name }] */
  reset(players) {
    this.names = players.map(p => p.name);
    this.pos = players.map(() => 0);
    this.turn = 0;
    this.current = null;
    this.entries = players.map(() => []);                 // por jugador: [{ turn, icon, text, kind }]
    this.duels = players.map(() => players.map(() => 0));  // duelos[a][b]: cuántos duelos tuvieron a y b
    // "traer de hijo" = ganarle duelos: wins[a][b] es cuántos duelos a le ganó a b
    this.wins = players.map(() => players.map(() => 0));
    // ataques que sí pegaron (cañón, batazo, misiles, bomba compartida): hits[a][b]
    this.hits = players.map(() => players.map(() => 0));
  }

  get ready() { return !!this.entries; }

  add(i, icon, text, kind = 'move') {
    if (i == null || !this.entries?.[i]) return;
    this.entries[i].push({ turn: this.turn, icon, text, kind });
  }

  own(a, b, n = 1) { if (a != null && b != null && a !== b) this.hits[a][b] += n; }

  record(e) {
    if (!this.entries) return;
    const N = i => this.names[i] ?? '?';
    const p = e.p;
    switch (e.t) {
      case 'turn':
        this.turn++;
        this.current = e.p;
        break;
      case 'dice':
        if (e.ctx === 'move') this.add(p, '🎲', `Tiró ${dice(e.values)} (estaba en ${cell(this.pos[p])})`, 'roll');
        break;
      case 'move': {
        const to = e.path[e.path.length - 1];
        const back = to < e.from;
        this.add(p, back ? '⬅️' : '🚶', `${back ? 'Retrocedió' : 'Avanzó'} de ${cell(e.from)} a ${cell(to)}${e.bounced ? ' (rebotó en la meta)' : ''}`);
        this.pos[p] = to;
        break;
      }
      case 'stuck':
        this.add(p, '⛔', `Se pasó: necesitaba exactamente ${e.need}`);
        break;
      case 'ladder':
        this.add(p, '🪜', `Escalera: subió de ${e.from} a ${e.to}`, 'good');
        this.pos[p] = e.to;
        break;
      case 'snake':
        this.add(p, '🐍', `Serpiente: bajó de ${e.from} a ${e.to}`, 'bad');
        this.pos[p] = e.to;
        break;
      case 'pipe':
        this.add(p, '🧪', `Tubería: de ${e.from} a ${e.to}`, e.to > e.from ? 'good' : 'bad');
        this.pos[p] = e.to;
        break;
      case 'frog': {
        const to = e.path[e.path.length - 1] ?? e.at;
        this.add(p, e.robot ? '🤖' : '🐸', `${e.robot ? 'Ranita robot' : 'Ranita'}: ${FROG_DIRS[e.dir]?.arrow ?? ''} ${e.jumps} brinco${e.jumps === 1 ? '' : 's'}, de ${e.at} a ${to}`);
        this.pos[p] = to;
        break;
      }
      case 'spoon':
        this.add(p, '🥄', `Cuchara: salió volando de ${e.at} a ${e.to}`);
        this.pos[p] = e.to;
        break;
      case 'duelStart':
        this.duels[e.a][e.b]++;
        this.duels[e.b][e.a]++;
        this.add(e.a, '⚔️', `Duelo contra ${N(e.b)} en la casilla ${e.cell}`, 'duel');
        this.add(e.b, '⚔️', `Duelo contra ${N(e.a)} en la casilla ${e.cell}`, 'duel');
        break;
      case 'duelResult':
        this.wins[e.winner][e.loser]++;
        this.add(e.winner, '🏆', `Le ganó el duelo a ${N(e.loser)} (${e.wSum} contra ${e.lSum})`, 'good');
        this.add(e.loser, '💀', `Perdió el duelo contra ${N(e.winner)} (${e.lSum} contra ${e.wSum})`, 'bad');
        break;
      case 'toStart':
        this.add(p, '🏠', `Regresó a la salida desde la ${e.from}`, 'bad');
        this.pos[p] = 0;
        break;
      case 'freeze':
        this.add(p, '❄️', `Quedó congelado ${e.turns || 1} turno${(e.turns || 1) === 1 ? '' : 's'}`, 'bad');
        break;
      case 'frozenSkip':
        this.add(p, e.kind === 'stun' ? '💫' : '❄️', `Perdió el turno (${e.kind === 'stun' ? 'aturdido' : 'congelado'})`, 'bad');
        break;
      case 'noDuel':
        this.add(p, '🚫', `No hubo duelo en la casilla ${e.cell}: ${N(e.frozen)} no se podía mover`);
        break;
      case 'stunnedSkip':
        this.add(p, '💫', `Cayó en una casilla especial (${e.cell}) pero estaba ${e.frozenKind === 'ice' ? 'congelado' : 'aturdido'}`);
        break;
      case 'cannon':
        if (e.mode === 'launch') {
          this.add(p, '💨', `El cañón lo disparó de ${e.at} a la casilla de ${N(e.target)} (${e.to})`);
          this.add(e.target, '💨', `${N(p)} llegó a su casilla disparado por un cañón`);
          this.pos[p] = e.to;
        } else if (e.mode === 'shoot') {
          this.shot(p, e.target, e.hit, e.turns, e.dodged);
        } else if (e.mode === 'ball') {
          this.add(p, '💣', e.hit.length ? `Su bala rebotadora le pegó a ${e.hit.map(N).join(', ')}` : 'Su bala rebotadora no le pegó a nadie');
          e.hit.forEach(i => { this.own(p, i); this.add(i, '💣', `Le pegó la bala rebotadora de ${N(p)} (aturdido ${e.turns})`, 'bad'); });
        } else if (e.mode === 'aim') {
          this.add(p, '🎯', 'Cayó en un cañón: ¡a apuntar!');
        }
        break;
      case 'cannonShot':
        this.shot(p, e.target, e.hit, e.turns, e.dodged);
        break;
      case 'hook':
        if (e.effect === 'bat') {
          this.own(p, e.target);
          this.add(p, '🏏', `Se trajo a ${N(e.target)} y le dio un batazo (voló ${e.back} casillas)`, 'good');
          this.add(e.target, '🏏', `${N(p)} se lo trajo y le dio un batazo: de ${cell(e.from)} a ${cell(e.batTo)}${e.resisted ? ' (lo resistió)' : ` (aturdido ${e.turns})`}`, 'bad');
          this.pos[e.target] = e.batTo;
        } else {
          this.add(p, '⛓️', `Se trajo a ${N(e.target)} con la cadena a la casilla ${e.to}`);
          this.add(e.target, '⛓️', `${N(p)} se lo trajo con la cadena: de ${cell(e.from)} a la ${e.to}`);
          this.pos[e.target] = e.to;
        }
        break;
      case 'hookStart':
        if (e.mode === 'none') this.add(p, '⛓️', 'Lanzó la cadena, pero no había a quién traerse');
        break;
      case 'rocket': {
        const others = e.hits.filter(h => h.p !== p);
        const me = e.hits.find(h => h.p === p);
        this.add(p, '🚀', `Lanzó ${e.zones.length} misil${e.zones.length === 1 ? '' : 'es'}: ${others.length ? `alcanzó a ${others.map(h => N(h.p)).join(', ')}` : `no alcanzó a nadie${me ? ' más' : ''}`}${me ? ` (y le tocó a él: aturdido ${me.turns})` : ''}`);
        others.forEach(h => { this.own(p, h.p); this.add(h.p, '🚀', `Le cayó un misil de ${N(p)} (aturdido ${h.turns})`, 'bad'); });
        break;
      }
      case 'bombFound':
        this.add(p, '💣', `Encontró una bomba en la casilla ${e.at} (${e.wires} cables)`);
        break;
      case 'bombDefused':
        this.add(p, '✅', 'Desactivó la bomba', 'good');
        break;
      case 'bomb': {
        const to = e.path[e.path.length - 1] ?? e.at;
        this.add(p, '💥', `Le explotó la bomba: voló de ${e.at} a ${to} (aturdido ${e.turns})`, 'bad');
        this.pos[p] = to;
        (e.also || []).forEach(a => {
          this.own(p, a.p);
          this.add(a.p, '💥', `Lo alcanzó la bomba de ${N(p)}: voló a la ${a.to} (aturdido ${a.turns})`, 'bad');
          this.pos[a.p] = a.to;
        });
        break;
      }
      case 'mystery': {
        const M = MYSTERY_EVENTS[e.key];
        const forWho = e.who == null ? '' : e.who === 'all' ? ' para todos 👥' : e.who === p ? '' : ` (lo hizo ${N(e.who)})`;
        this.add(p, '❓', `Casilla misteriosa: ${M?.icon ?? ''} ${M?.title ?? e.key}${forWho}`);
        if (e.who != null && e.who !== 'all' && e.who !== p) this.add(e.who, '❓', `La casilla misteriosa de ${N(p)} le tocó: ${M?.icon ?? ''} ${M?.title ?? e.key}`);
        (e.moves || []).forEach(m => {
          const ghost = e.forced?.includes(m.p) ? ' ✋ (estaba aturdido: lo movió una fuerza sobrenatural)' : '';
          this.add(m.p, '🔀', `${M?.title ?? 'Casilla misteriosa'}: de ${cell(m.from)} a ${cell(m.to)}${m.p !== p ? ` (por ${N(p)})` : ''}${ghost}`);
          this.pos[m.p] = m.to;
        });
        break;
      }
      case 'bat':
        if (e.reason === 'noDuel') this.own(p, e.target);
        this.add(p, '🏏', e.reason === 'noDuel' ? `${N(e.target)} no podía tener duelo… y le dio un batazo de todos modos` : `Le dio un batazo a ${N(e.target)} (duelo)`, 'good');
        this.add(e.target, '🏏', `Batazo de ${N(p)}: de la ${e.at} a ${cell(e.batTo)}${e.iceBreak ? ' (se le rompió el hielo)' : ''}${e.resisted ? ' (lo resistió)' : e.turns ? ` (aturdido ${e.turns})` : ''}`, 'bad');
        this.pos[e.target] = e.batTo;
        break;
      case 'gather':
        (e.moves || []).forEach(m => {
          this.add(m.p, '🐸', `Ranita para todos: fue de ${cell(m.from)} a la ${m.to} (de ${N(p)}) para brincar desde ahí`);
          this.pos[m.p] = m.to;
        });
        break;
      case 'cannonAll': {
        const hit = e.shots.filter(s => s.turns);
        this.add(p, '💣', `Cañonazo para todos: ${hit.length ? `aturdió a ${hit.map(s => N(s.target)).join(', ')}` : 'nadie quedó aturdido'}`, 'good');
        e.shots.forEach(s => {
          if (s.turns) this.own(p, s.target);
          this.add(s.target, '💣', `Cañonazo de ${N(p)} para todos: ${s.turns ? `aturdido ${s.turns} turno` : 'se salvó'}`, s.turns ? 'bad' : 'good');
        });
        break;
      }
      case 'hookAll':
        this.add(p, '🏏', `¡Ven aquí todos!: bateó a ${e.hits.map(h => N(h.target)).join(', ') || 'nadie'}`, 'good');
        e.hits.forEach(h => {
          this.own(p, h.target);
          this.add(h.target, '🏏', `${N(p)} se trajo a todos y le dio un batazo: de ${cell(h.from)} a ${cell(h.batTo)}${h.turns ? ` (aturdido ${h.turns})` : ''}`, 'bad');
          this.pos[h.target] = h.batTo;
        });
        break;
      case 'fxSkip':
        this.add(p, '🏁', `Estaba en la salida: no pudo hacer ${MYSTERY_EVENTS[e.key]?.title ?? e.key}`);
        break;
      case 'bowlStart':
        this.add(p, '🎳', e.mode === 'all' ? 'Bolera para todos: los acomodó en fila' : `Cayó en la casa bolera (casilla ${e.at})`);
        break;
      case 'bowl': {
        (e.lineup || []).forEach(m => { this.add(m.p, '🎳', `${N(p)} lo puso en la fila de la bola: de ${cell(m.from)} a la ${m.to}`); this.pos[m.p] = m.to; });
        const hits = e.results.filter(r => !r.dodged);
        this.add(p, '🎳', `Tiró la bola ${FROG_DIRS[e.dir]?.arrow ?? ''}: ${hits.length ? `¡CHUSA! a ${hits.map(r => N(r.p)).join(', ')}` : 'no le pegó a nadie'}`, hits.length ? 'good' : 'move');
        e.results.forEach(r => {
          this.pos[r.p] = r.to;
          if (r.dodged) this.add(r.p, '🤸', `Esquivó la bola de ${N(p)}`, 'good');
          else {
            this.own(p, r.p);
            this.add(r.p, '🎳', `¡CHUSA! La bola de ${N(p)} lo mandó de la ${r.at} a la ${r.to}${r.turns ? ` (aturdido ${r.turns})` : ''}`, 'bad');
          }
        });
        break;
      }
      case 'lucky':
        this.add(p, '🍀', `¡Día de suerte en la casilla ${e.cell}! Tira un dado más`, 'good');
        break;
      case 'extra':
        if (!e.lucky) this.add(p, '✨', 'Turno extra', 'good');
        break;
      case 'win':
        this.add(p, '🏆', '¡Ganó la partida!', 'good');
        break;
    }
  }

  shot(p, ti, hit, turns, dodged) {
    const N = i => this.names[i] ?? '?';
    if (dodged) {
      this.add(p, '💥', `Le disparó a ${N(ti)}, pero lo esquivó`);
      this.add(ti, '🤸', `Esquivó la bala de ${N(p)}`, 'good');
      return;
    }
    if (!hit?.includes(ti)) return;
    this.own(p, ti);
    this.add(p, '💥', `Le disparó a ${N(ti)} con el cañón (aturdido ${turns})`, 'good');
    this.add(ti, '💥', `${N(p)} le disparó con el cañón (aturdido ${turns})`, 'bad');
  }

  /** Resumen de un jugador: con quién tuvo más duelos, a quién trajo de hijo y quién lo trajo de hijo. */
  summary(i) {
    const n = this.names.length;
    const best = row => {
      let top = 0, who = [];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        if (row(j) > top) { top = row(j); who = [j]; } else if (row(j) === top && top > 0) who.push(j);
      }
      return { count: top, who };
    };
    const duels = this.duels[i];
    return {
      totalDuels: sum(duels),
      duelsWon: sum(this.wins[i]),
      duelsLost: this.wins.reduce((a, r) => a + r[i], 0),
      mostDuels: best(j => duels[j]),
      owns: best(j => this.wins[i][j]),         // a quién trajo de hijo (le ganó más duelos)
      ownedBy: best(j => this.wins[j][i]),      // quién lo trajo de hijo
      rivals: this.vsOf(i).map(v => ({ p: v.seat, ...v })),
    };
  }

  /** Contra cada rival: duelos, ganados, perdidos y ataques dados/recibidos (lo guarda el servidor). */
  vsOf(i) {
    return this.names.map((_, j) => j).filter(j => j !== i).map(j => ({
      seat: j, duels: this.duels[i][j], won: this.wins[i][j], lost: this.wins[j][i], hits: this.hits[i][j], hitBy: this.hits[j][i],
    }));
  }
}
