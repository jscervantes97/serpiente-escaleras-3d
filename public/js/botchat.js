// Los bots también hablan 🤖💬: según lo que pasa en la jugada, algún bot manda una de las frases del chat.
// Función pura: la usan el servidor (en línea, para que todos vean lo mismo) y la partida local.
// Agrega eventos { t:'say', p, text } justo después del evento que los provoca, así el mensaje
// aparece en el momento en que se ve la jugada.
import { REACTION_PHRASES } from './config.js';

const [CHINGA, CALAJO, JIJI, MAMASTE, SPTM, NOMBRE, APOCO] = REACTION_PHRASES;

const MAX_PER_PLAY = 2;      // como mucho 2 mensajes de bots por jugada (para que no sea spam)
const LONG_LADDER = 15;      // una escalera de 15 casillas o más ya es "te mamaste"

/**
 * events: eventos del motor · players: [{ cpu }] (los bots son los cpu)
 * Devuelve una lista nueva con los { t:'say' } intercalados.
 */
export function addBotChat(events, players, rng = Math.random) {
  const bots = players.map((p, i) => (p.cpu ? i : -1)).filter(i => i >= 0);
  if (!bots.length) return events;
  const out = [];
  const spoke = new Set();
  const cool = new Set();   // bots que ya mandaron 😎 en esta jugada
  let said = 0;
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const isBot = i => i != null && players[i]?.cpu;

  /** El bot i dice `text` con probabilidad `chance` (si no ha hablado en esta jugada). */
  const say = (i, text, chance = 1) => {
    if (!isBot(i) || spoke.has(i) || said >= MAX_PER_PLAY || rng() >= chance) return false;
    spoke.add(i);
    said++;
    out.push({ t: 'say', p: i, text, bot: true });
    return true;
  };
  /** Algún bot (que no sea `not`) se burla o comenta. */
  const someBot = (text, chance, ...not) => {
    const free = bots.filter(i => !not.includes(i) && !spoke.has(i));
    if (free.length) say(pick(free), text, chance);
  };
  /** A alguien le fue mal: si es bot se queja; otro bot se ríe. */
  const ouch = (victim, complaint, chance = 0.9) => {
    say(victim, complaint, chance);
    someBot(JIJI, 0.7, victim);
  };

  for (const e of events) {
    out.push(e);
    switch (e.t) {
      case 'snake':
        ouch(e.p, CALAJO);
        break;
      case 'pipe':
        if (e.to < e.from) ouch(e.p, CALAJO, 0.6);
        break;
      case 'move': {
        // retrocede (duelo de avance y retroceso, ¡para atrás!…)
        const to = e.path[e.path.length - 1];
        if (to < e.from && !e.bounced) ouch(e.p, CALAJO, 0.6);
        break;
      }
      case 'toStart':
        ouch(e.p, pick([CHINGA, CALAJO]));
        break;
      case 'ladder':
        if (e.to - e.from >= LONG_LADDER) someBot(MAMASTE, 0.6, e.p);
        break;
      case 'duelResult':
        // el bot que pierde se enoja; a veces el que gana se ríe
        say(e.loser, pick([CHINGA, CALAJO]), 0.95);
        say(e.winner, JIJI, 0.35);
        break;
      case 'mystery':
        if (e.key === 'allTo') someBot(NOMBRE, 0.95);
        else if (e.key === 'shuffle' && e.moves?.length) someBot(NOMBRE, 0.5);
        else if ((e.key === 'swap' || e.key === 'swapMe') && e.moves?.length) {
          // al que le tocó perder lugar con el intercambio
          const loser = e.moves.find(m => m.to < m.from);
          if (loser) say(loser.p, NOMBRE, 0.6);
        }
        break;
      case 'hook':
        if (e.effect === 'bat') {
          if (e.resisted) say(e.target, SPTM, 0.6);
          else say(e.target, pick([APOCO, CHINGA]), 0.8);
          someBot(JIJI, 0.5, e.target, e.p);
        }
        break;
      case 'cannonShot':
      case 'cannon':
        if (e.dodged) say(e.target, SPTM, 0.7);
        else (e.hit || []).forEach(i => say(i, pick([APOCO, SPTM]), 0.6));
        break;
      case 'rocket':
        (e.hits || []).forEach(h => say(h.p, h.p === e.p ? CALAJO : pick([APOCO, NOMBRE]), 0.5));
        break;
      case 'bomb':
        ouch(e.p, CALAJO, 0.8);
        break;
      case 'bombDefused':
        someBot(MAMASTE, 0.4, e.p);
        break;
      case 'bat':
        say(e.target, e.resisted ? SPTM : pick([CHINGA, APOCO, CALAJO]), 0.85);
        someBot(JIJI, 0.6, e.target, e.p);
        break;
      case 'gather':
        someBot(NOMBRE, 0.6, e.p);
        break;
      case 'cannonAll':
        e.shots.filter(s => s.turns).forEach(s => say(s.target, pick([APOCO, CALAJO]), 0.6));
        e.shots.filter(s => !s.turns).forEach(s => say(s.target, SPTM, 0.4));
        break;
      case 'hookAll':
        e.hits.forEach(h => say(h.target, pick([CHINGA, APOCO, NOMBRE]), 0.6));
        break;
      case 'bowl':
        // ¡chusa!: el bot al que le pegan se enoja, otro se ríe; el que la esquiva presume
        e.results.filter(r => !r.dodged).forEach(r => say(r.p, pick([CALAJO, APOCO, CHINGA]), 0.85));
        e.results.filter(r => r.dodged).forEach(r => say(r.p, SPTM, 0.6));
        if (e.results.some(r => !r.dodged)) someBot(JIJI, 0.6, ...e.results.map(r => r.p));
        break;
      case 'spoon':
        // ¿cuchara? 😎: TODOS los bots mandan la carita (una vez por jugada; no cuenta para el límite)
        bots.forEach(i => { if (!cool.has(i)) { cool.add(i); out.push({ t: 'say', p: i, text: '😎', bot: true }); } });
        break;
      case 'lucky':
        someBot(MAMASTE, 0.8, e.p);
        say(e.p, SPTM, 0.6);
        break;
      case 'win':
        say(e.p, JIJI, 0.6);
        someBot(pick([NOMBRE, CHINGA]), 0.9, e.p);
        break;
    }
  }
  return said || cool.size ? out : events;
}
