// Configuración general del juego

export const COLS = 10;           // columnas del tablero (las filas dependen del tamaño)
export const CELL = 1;            // tamaño de cada casilla en unidades 3D
export const TILE_TOP = 0.12;     // altura de la cara superior de las casillas
export const PIPE_H = 0.5;        // altura de las tuberías
export const BOARD_SIZES = [100, 200, 300];

export const PLAYER_COLORS = [
  { name: 'Rojo',     hex: 0xe63946, css: '#e63946' },
  { name: 'Azul',     hex: 0x3a86ff, css: '#3a86ff' },
  { name: 'Verde',    hex: 0x2ec27e, css: '#2ec27e' },
  { name: 'Amarillo', hex: 0xffc300, css: '#ffc300' },
  { name: 'Morado',   hex: 0x9b5de5, css: '#9b5de5' },
  { name: 'Naranja',  hex: 0xff7a1a, css: '#ff7a1a' },
  { name: 'Rosa',     hex: 0xff5fa2, css: '#ff5fa2' },
  { name: 'Cian',     hex: 0x00c2d1, css: '#00c2d1' },
];

export const MAX_PLAYERS = PLAYER_COLORS.length; // 8

export const SNAKE_COLORS = [
  [0x3fa34d, 0xc9e265], // verde
  [0xd62828, 0xf7b267], // rojo
  [0x7b2cbf, 0xe0aaff], // morado
  [0xf77f00, 0xfcbf49], // naranja
  [0x1d7874, 0x9ae5e6], // turquesa
];

const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

const shuffle = arr => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Genera una distribución aleatoria del tablero (cambia en cada partida).
 * - Por cada 100 casillas: 10 escaleras, 10 serpientes, 5 tuberías, 5 casillas misteriosas ❓
 *   5 casillas de ranita 🐸 y 5 de cuchara 🥄.
 * - Zona final (extra): meta | vacía | tubería, cabeza de serpiente y final de escalera
 *   (orden al azar). Esas 3 son adicionales: en 100 hay 11 escaleras, 11 serpientes y 6 tuberías.
 */
export function generateLayout(total) {
  const rows = total / COLS;
  const rowOf = n => Math.floor((n - 1) / COLS);
  const used = new Set([1, total, total - 1]);   // la penúltima siempre queda vacía
  const ladders = {};
  const snakes = {};
  const pipes = [];
  const mystery = [];

  // ---- zona final ----
  const finalCells = [total - 4, total - 3, total - 2];
  const kinds = shuffle(['pipe', 'snake', 'ladder']);
  finalCells.forEach(c => used.add(c));
  finalCells.forEach((c, i) => {
    if (kinds[i] === 'ladder') {
      // la escalera LLEGA a esta casilla (empieza más abajo en el tablero)
      let a, tries = 0;
      do { a = c - rnd(COLS - 2, Math.min(42, Math.round(total * 0.45))); }
      while ((a < 2 || used.has(a) || rowOf(a) === rowOf(c)) && tries++ < 500);
      ladders[a] = c;
      used.add(a);
    } else if (kinds[i] === 'pipe') pipes.push(c);
    else {
      let t, tries = 0;
      do { t = c - rnd(COLS + 2, Math.min(48, Math.round(total * 0.5))); }
      while ((t < 2 || used.has(t) || rowOf(t) === rowOf(c)) && tries++ < 500);
      snakes[c] = t;
      used.add(t);
    }
  });

  // ---- escaleras y serpientes al azar ----
  const per100 = total / 100;
  const nLadders = 10 * per100 + 1;   // +1 = la de la zona final
  const nSnakes = 10 * per100 + 1;
  let tries = 0;
  while (Object.keys(ladders).length < nLadders && tries++ < 5000) {
    const a = rnd(2, total - COLS - 1);
    const b = a + rnd(COLS - 2, Math.min(42, Math.round(total * 0.45)));
    if (b >= total || used.has(a) || used.has(b) || rowOf(a) === rowOf(b)) continue;
    ladders[a] = b;
    used.add(a).add(b);
  }
  tries = 0;
  while (Object.keys(snakes).length < nSnakes && tries++ < 5000) {
    const h = rnd(COLS + 2, total - 1);
    const t = h - rnd(COLS - 2, Math.min(48, Math.round(total * 0.5)));
    if (t < 2 || used.has(h) || used.has(t) || rowOf(h) === rowOf(t)) continue;
    snakes[h] = t;
    used.add(h).add(t);
  }

  // ---- tuberías ----
  const nPipes = 5 * per100 + 1;     // 6, 11, 16 (+1 = la de la zona final)
  tries = 0;
  while (pipes.length < nPipes && tries++ < 8000) {
    const c = rnd(4, total - 5);
    if (used.has(c) || pipes.some(p => Math.abs(p - c) < 3)) continue;
    pipes.push(c);
    used.add(c);
  }
  pipes.sort((a, b) => a - b);

  // ---- casillas misteriosas ----
  const nMystery = 5 * per100;
  tries = 0;
  while (mystery.length < nMystery && tries++ < 8000) {
    const c = rnd(5, total - 6);
    if (used.has(c) || mystery.some(m => Math.abs(m - c) < 3)) continue;
    mystery.push(c);
    used.add(c);
  }
  mystery.sort((a, b) => a - b);

  // ---- casillas de ranita 🐸 ----
  const frogs = [];
  const nFrogs = 5 * per100;
  tries = 0;
  while (frogs.length < nFrogs && tries++ < 8000) {
    const c = rnd(5, total - 6);
    if (used.has(c) || frogs.some(f => Math.abs(f - c) < 3)) continue;
    frogs.push(c);
    used.add(c);
  }
  frogs.sort((a, b) => a - b);

  // ---- casillas de cuchara 🥄 (catapulta) ----
  const spoons = [];
  const nSpoons = 5 * per100;
  tries = 0;
  while (spoons.length < nSpoons && tries++ < 8000) {
    const c = rnd(5, total - 6);
    if (used.has(c) || spoons.some(f => Math.abs(f - c) < 3)) continue;
    spoons.push(c);
    used.add(c);
  }
  spoons.sort((a, b) => a - b);

  return { total, cols: COLS, rows, ladders, snakes, pipes, mystery, frogs, spoons };
}

// Consecuencias posibles de un duelo
export const DUEL_MODES = {
  home: {
    icon: '🏠', title: 'Regreso a casa',
    desc: 'El ganador se queda en la casilla y el perdedor vuelve a la salida.',
  },
  swing: {
    icon: '↕️', title: 'Avance y retroceso',
    desc: 'El ganador avanza el total de sus dados y el perdedor retrocede el total de los suyos.',
  },
  freeze: {
    icon: '❄️', title: 'Congelado',
    desc: 'El ganador avanza la diferencia entre los dados y el perdedor queda congelado: pierde su siguiente turno.',
  },
};

/** Máximo de dados según el tamaño del tablero: 100 → 1, 200 → 2, 300 → 3. */
export const maxDiceFor = total => Math.max(1, Math.floor(total / 100));

// Eventos de las casillas misteriosas ❓
export const MYSTERY_EVENTS = {
  shuffle: { icon: '🔀', title: 'Revolución', desc: 'Todos los jugadores cambian de lugar al azar.' },
  swap: { icon: '🔄', title: 'Cambio de lugares', desc: 'Dos jugadores al azar intercambian sus posiciones.' },
  swapMe: { icon: '🎯', title: 'El destino elige', desc: 'Una ruleta elige a un jugador y tú intercambias tu lugar con él.' },
  allTo: { icon: '🌋', title: '¡Todos a…!', desc: 'Todos los jugadores van a la salida, a la mitad o casi a la meta.' },
  rocket: { icon: '🚀', title: 'Cohete', desc: 'Sales disparado hasta quedar justo detrás del líder. Si tú vas primero, avanzas 10.' },
  frog: { icon: '🐸', title: '¡Ranita!', desc: 'Brincas como ranita: una ruleta elige la dirección y cuántas casillas (1 a 6).' },
  forward: { icon: '⏩', title: '¡Adelante!', desc: 'Una ruleta elige a un jugador y avanza lo que salga en el dado.' },
  back: { icon: '⏪', title: '¡Para atrás!', desc: 'Una ruleta elige a un jugador y retrocede lo que salga en el dado.' },
};

/**
 * Direcciones del brinco de la ranita, en el orden de la ruleta (sentido del reloj).
 * dr: +1 = hacia la meta (fila de arriba); dc: +1 = a la derecha.
 * grid: posición en la cuadrícula de 3x3 del panel (0..8, el 4 es la ranita).
 */
export const FROG_DIRS = [
  { dr: 1, dc: -1, arrow: '↖', grid: 0 },
  { dr: 1, dc: 0, arrow: '⬆', grid: 1 },
  { dr: 1, dc: 1, arrow: '↗', grid: 2 },
  { dr: 0, dc: 1, arrow: '➡', grid: 5 },
  { dr: -1, dc: 1, arrow: '↘', grid: 8 },
  { dr: -1, dc: 0, arrow: '⬇', grid: 7 },
  { dr: -1, dc: -1, arrow: '↙', grid: 6 },
  { dr: 0, dc: -1, arrow: '⬅', grid: 3 },
];
export const FROG_MAX_JUMPS = 6;

export const MYSTERY_ZONES = ['🏁 Salida', '⛰️ Mitad', '🏆 Casi meta'];

// Reacciones rápidas durante la partida
export const REACTION_EMOJIS = ['😂', '😡', '😭', '😎', '🥄', '❓'];
export const REACTION_PHRASES = ['Chingadamadre contigo', 'CALAJO', 'JIJIJIJA'];
export const REACTION_MAX = 40;
