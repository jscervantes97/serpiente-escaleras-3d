// Estadísticas de un jugador a partir de sus partidas guardadas (perfil → 📊 Mis estadísticas).
import { BOARD_SHAPES, BOARD_PATHS, PATH_SHAPES } from '../public/js/config.js';

/** Clave y nombre de un mapa: forma (+ recorrido) + tamaño. */
export function mapKey(map) {
  const path = PATH_SHAPES.includes(map.shape) ? map.path || 'zigzag' : null;
  return [map.shape, path, map.size].filter(Boolean).join(':');
}
export function mapLabel(map) {
  const S = BOARD_SHAPES[map.shape] || { icon: '🎲', name: map.shape };
  const P = PATH_SHAPES.includes(map.shape) ? BOARD_PATHS[map.path || 'zigzag'] : null;
  return `${S.icon} ${S.name}${P ? ` · ${P.name}` : ''} · ${map.size}`;
}

/**
 * profileId: el jugador; matches: sus partidas (más nuevas primero);
 * nameOf(profileId): nombre actual de un perfil (por si se cambió el nombre).
 */
export function computeStats(profileId, matches, nameOf, recent = 25) {
  const rivals = new Map();   // clave -> { key, name, cpu, duels, won, lost, games }
  const maps = new Map();     // clave -> { key, label, played, won }
  let won = 0, duelsWon = 0, duelsLost = 0, points = 0;

  const rivalOf = o => {
    // los bots se juntan en uno solo; los humanos por perfil (o por nombre si no tenían perfil)
    const key = o.cpu ? 'cpu' : o.profileId ? `p:${o.profileId}` : `n:${o.name}`;
    if (!rivals.has(key)) {
      rivals.set(key, { key, name: o.cpu ? '🤖 Los bots' : (o.profileId && nameOf(o.profileId)) || o.name, cpu: !!o.cpu, duels: 0, won: 0, lost: 0, games: 0 });
    }
    return rivals.get(key);
  };

  const list = [];
  for (const m of matches) {
    const me = m.players.find(x => x.profileId === profileId);
    if (!me) continue;
    if (me.won) won++;
    duelsWon += me.duelsWon || 0;
    duelsLost += me.duelsLost || 0;
    points += me.earned || 0;
    const mk = mapKey(m.map);
    if (!maps.has(mk)) maps.set(mk, { key: mk, label: mapLabel(m.map), played: 0, won: 0 });
    const mp = maps.get(mk);
    mp.played++;
    if (me.won) mp.won++;

    let victim = null, bully = null;
    for (const v of me.vs || []) {
      const o = m.players[v.seat];
      if (!o) continue;
      const r = rivalOf(o);
      r.duels += v.duels;
      r.won += v.won;
      r.lost += v.lost;
      r.games++;
      if (v.won && (!victim || v.won > victim.n)) victim = { name: o.cpu ? o.name : r.name, n: v.won };
      if (v.lost && (!bully || v.lost > bully.n)) bully = { name: o.cpu ? o.name : r.name, n: v.lost };
    }
    if (list.length < recent) {
      list.push({
        endedAt: m.endedAt, map: mapLabel(m.map), players: m.players.length, place: me.place, won: !!me.won,
        finalPos: me.finalPos, total: m.map.size, earned: me.earned || 0, turns: m.turns || 0,
        duelsWon: me.duelsWon || 0, duelsLost: me.duelsLost || 0, victim, bully,
        winner: m.players[m.winner]?.cpu ? m.players[m.winner].name : (m.players[m.winner]?.profileId && nameOf(m.players[m.winner].profileId)) || m.players[m.winner]?.name || null,
        stats: me.stats || {},
      });
    }
  }

  const all = [...rivals.values()];
  const top = (arr, f) => {
    const best = Math.max(0, ...arr.map(f));
    return best ? { count: best, who: arr.filter(x => f(x) === best).map(x => x.name) } : { count: 0, who: [] };
  };
  // "qué jugador": primero los rivales de verdad; los bots sólo si ningún humano cuenta
  const humans = all.filter(r => !r.cpu);
  const pick = f => { const h = top(humans, f); return h.count ? h : top(all, f); };
  const mapList = [...maps.values()].sort((a, b) => b.played - a.played || b.won - a.won);
  const played = matches.length;
  return {
    played,
    won,
    lost: played - won,
    winRate: played ? Math.round((won / played) * 100) : 0,
    duelsWon,
    duelsLost,
    points,
    owns: pick(r => r.won),        // a quién ha traído más de hijo (más duelos ganados contra él)
    ownedBy: pick(r => r.lost),    // quién lo ha traído más de hijo
    mostDuels: pick(r => r.duels),
    favoriteMap: mapList[0] || null,   // el que más ha jugado
    bestMap: [...mapList].filter(x => x.won).sort((a, b) => b.won - a.won || (b.won / b.played) - (a.won / a.played))[0] || null,
    maps: mapList,
    rivals: all.sort((a, b) => (b.won + b.lost) - (a.won + a.lost) || b.games - a.games),
    recent: list,
  };
}
