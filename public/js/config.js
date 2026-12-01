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

/**
 * Genera una distribución aleatoria del tablero (cambia en cada partida):
 * serpientes, escaleras y tuberías.
 * Tuberías: 8, 12 o 16 según el tamaño (100 / 200 / 300).
 */
export function generateLayout(total) {
  const rows = total / COLS;
  const rowOf = n => Math.floor((n - 1) / COLS);
  const used = new Set([1, total]);
  const ladders = {};
  const snakes = {};

  const nLadders = Math.round(total * 0.08);
  const nSnakes = Math.round(total * 0.09);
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

  const pipes = [];
  const nPipes = 4 + total / 25; // 8, 12, 16
  tries = 0;
  while (pipes.length < nPipes && tries++ < 8000) {
    const c = rnd(4, total - 2);
    if (used.has(c) || pipes.some(p => Math.abs(p - c) < 3)) continue;
    pipes.push(c);
    used.add(c);
  }
  pipes.sort((a, b) => a - b);

  return { total, cols: COLS, rows, ladders, snakes, pipes };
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
