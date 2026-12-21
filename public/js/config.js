import { SHAPE_PATHS } from './shapes.js';
// Configuración general del juego

export const COLS = 10;           // columnas del tablero (las filas dependen del tamaño)
export const CELL = 1;            // tamaño de cada casilla en unidades 3D
export const TILE_TOP = 0.12;     // altura de la cara superior de las casillas
export const PIPE_H = 0.8;        // altura de las tuberías
export const BOARD_SIZES = [150, 250, 350];

/* =========================================================
   Forma del tablero
   ========================================================= */
export const BOARD_SHAPES = {
  vertical:   { icon: '↕️', name: 'Vertical',   desc: 'Filas de 10, hacia arriba' },
  horizontal: { icon: '↔️', name: 'Horizontal', desc: 'Tablero a lo ancho' },
  square:     { icon: '⏹️', name: 'Cuadrado',   desc: 'Tablero cuadrado' },
  triangle:   { icon: '🔺', name: 'Triángulo',  desc: 'Pirámide: la meta en la punta' },
  star:       { icon: '⭐', name: 'Estrella',   desc: 'Sales de un pico y vas dando vueltas hasta el centro (5 picos en 150, 7 en 250, 9 en 350)' },
  target:     { icon: '🎯', name: 'Diana',      desc: 'Anillos redondos que se cierran hasta el centro' },
  diamond:    { icon: '💎', name: 'Rombo',      desc: 'De la punta de abajo, en vueltas, hasta el centro' },
  heart:      { icon: '❤️', name: 'Corazón',    desc: 'De la punta de abajo, en vueltas, hasta el centro' },
  treasure:   { icon: '🗺️', name: 'Tesoro',     desc: 'Mapa del tesoro: un camino que serpentea distinto en cada partida' },
};
/** Formas cuyo camino es distinto en cada partida (necesitan una semilla). */
export const RANDOM_SHAPES = ['treasure'];

/** Número pseudoaleatorio con semilla (para que todos vean el mismo mapa). */
export function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Mapa del tesoro: un camino que sube serpenteando (arriba, izquierda o derecha) sin tocarse a sí mismo,
 * así entre una vuelta y otra queda un hueco y se ve como un caminito.
 */
function treasurePath(total, seed) {
  const W = Math.round(Math.sqrt(total * 2.3));   // 15 / 21 / 26 de ancho
  for (let attempt = 0; attempt < 60; attempt++) {
    const rng = seededRng(seed + attempt * 7919);
    const rint = (a, b) => a + Math.floor(rng() * (b - a + 1));
    const path = [[rint(1, W - 2), 0]];
    const used = new Set([path[0] + '']);
    const dirs = [[0, 1], [-1, 0], [1, 0]];
    let dir = 0, run = 0, runMax = rint(2, 5);
    const touches = ([x, y]) => {
      const n = path.length;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const k = [x + a, y + b] + '';
        if (!used.has(k)) continue;
        // sólo puede tocar a las dos últimas casillas del camino
        if (k !== path[n - 1] + '' && k !== (path[n - 2] || []) + '') return true;
      }
      return false;
    };
    let guard = 0;
    while (path.length < total && guard++ < total * 40) {
      const [x, y] = path[path.length - 1];
      // orden de preferencia: seguir derecho (si el tramo no se ha alargado mucho) o dar vuelta
      const turn = dirs.map((d, i) => i).filter(i => i !== dir && !(dirs[i][0] && dirs[i][0] === -dirs[dir][0]));
      if (rng() < 0.5) turn.reverse();
      const prefs = run < runMax ? [dir, ...turn] : [...turn, dir];
      let moved = false;
      for (const i of prefs) {
        const [dx, dy] = dirs[i];
        const c = [x + dx, y + dy];
        if (c[0] < 0 || c[0] >= W || used.has(c + '') || touches(c)) continue;
        if (i !== dir) { run = 0; runMax = i === 0 ? rint(1, 3) : rint(3, W); }
        dir = i; run++;
        path.push(c); used.add(c + '');
        moved = true;
        break;
      }
      if (!moved) break;   // se encerró: otro intento con otra semilla
    }
    if (path.length === total) return path;
  }
  // respaldo (casi imposible): zigzag simple
  return Array.from({ length: total }, (_, n) => { const r = Math.floor(n / W); return [r % 2 ? W - 1 - (n % W) : n % W, r * 2]; });
}

/** Franja de color de cada casilla de una figura: qué tan adentro está (vueltas desde la orilla). */
function ringDepth(xy) {
  const key = new Map();
  xy.forEach((c, i) => { if (c) key.set(c + '', i); });
  const depth = new Array(xy.length).fill(null);
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let fr = [];
  xy.forEach((c, i) => { if (c && N4.some(([a, b]) => !key.has([c[0] + a, c[1] + b] + ''))) { depth[i] = 0; fr.push(i); } });
  for (let d = 1; fr.length; d++) {
    const nx = [];
    for (const i of fr) for (const [a, b] of N4) {
      const j = key.get([xy[i][0] + a, xy[i][1] + b] + '');
      if (j != null && depth[j] == null) { depth[j] = d; nx.push(j); }
    }
    fr = nx;
  }
  return depth;
}
export const SHAPE_KEYS = Object.keys(BOARD_SHAPES);
// 'spiral' era una forma aparte: ahora es el cuadrado con recorrido de caracol
export const validShape = s => (SHAPE_KEYS.includes(s) ? s : s === 'spiral' ? 'square' : 'vertical');

/** Recorrido de los tableros rectangulares (vertical, horizontal y cuadrado). */
export const BOARD_PATHS = {
  zigzag: { icon: '〰️', name: 'Zigzag', desc: 'Fila por fila, de ida y vuelta' },
  spiral: { icon: '🌀', name: 'Caracol', desc: 'Por la orilla y hacia adentro: la meta queda en el centro' },
};
export const PATH_SHAPES = ['vertical', 'horizontal', 'square'];
export const validPath = (p, shape) => (shape === 'spiral' || p === 'spiral' ? 'spiral' : 'zigzag');

/**
 * Geometría de un tablero: posición (x = columna, y = fila; la fila 0 es la de enfrente)
 * de cada casilla 1..total. x puede ser .5 en el triángulo (filas como ladrillos).
 * Devuelve { shape, cols, rows, xy: [null, [x, y], ...], band: [null, n...], at(x, y) → casilla|null }.
 */
const gridCache = new Map();
export function boardGrid(total, shape = 'vertical', seed = 0, path = 'zigzag') {
  path = validPath(path, shape);
  shape = validShape(shape);
  if (!PATH_SHAPES.includes(shape)) path = 'zigzag';
  const key = `${shape}:${total}:${RANDOM_SHAPES.includes(shape) ? seed : 0}:${path}`;
  if (gridCache.has(key)) return gridCache.get(key);
  let xy = [null], band = [null];
  let cols, rows;
  const snake = (W, H) => {   // filas en zigzag, de abajo hacia arriba (la última puede quedar a medias)
    for (let n = 0; n < total; n++) {
      const r = Math.floor(n / W);
      const c = n % W;
      xy.push([r % 2 ? W - 1 - c : c, r]);
      band.push(r);
    }
  };
  if (PATH_SHAPES.includes(shape)) {
    if (shape === 'horizontal') {
      rows = total <= 150 ? 6 : 10;   // 150 = 25×6, 250 = 25×10, 350 = 35×10
      cols = Math.ceil(total / rows);
    } else if (shape === 'square') {
      cols = Math.ceil(Math.sqrt(total));   // 150 = 13×12, 250 = 16×16, 350 = 19×19
      rows = Math.ceil(total / cols);
    } else {
      cols = 10;   // 150 = 10×15, 250 = 10×25, 350 = 10×35
      rows = Math.ceil(total / cols);
    }
    if (path === 'zigzag') snake(cols, rows);
    else {
    // caracol: de la esquina de enfrente a la izquierda, por la orilla y hacia adentro (meta al centro)
    let x0 = 0, x1 = cols - 1, y0 = 0, y1 = rows - 1, ring = 0;
    while (xy.length <= total) {
      for (let x = x0; x <= x1 && xy.length <= total; x++) { xy.push([x, y0]); band.push(ring); }
      for (let y = y0 + 1; y <= y1 && xy.length <= total; y++) { xy.push([x1, y]); band.push(ring); }
      for (let x = x1 - 1; x >= x0 && y1 > y0 && xy.length <= total; x--) { xy.push([x, y1]); band.push(ring); }
      for (let y = y1 - 1; y > y0 && x1 > x0 && xy.length <= total; y--) { xy.push([x0, y]); band.push(ring); }
      x0++; x1--; y0++; y1--; ring++;
    }
    }
  } else if (SHAPE_PATHS[`${shape}:${total}`] || shape === 'treasure') {
    // figuras precalculadas, o el mapa del tesoro (al azar con semilla)
    let pts;
    if (shape === 'treasure') pts = treasurePath(total, seed || 1);
    else {
      const flat = SHAPE_PATHS[`${shape}:${total}`];
      pts = [];
      for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
    }
    const mx = Math.min(...pts.map(p => p[0])), my = Math.min(...pts.map(p => p[1]));
    xy = [null, ...pts.map(([x, y]) => [x - mx, y - my])];
    cols = Math.max(...xy.slice(1).map(p => p[0])) + 1;
    rows = Math.max(...xy.slice(1).map(p => p[1])) + 1;
    band = shape === 'treasure'
      ? [null, ...pts.map((_, i) => Math.floor(i / 10))]
      : ringDepth(xy);
  } else if (shape === 'triangle') {
    // filas impares de largo (1, 3, 5…) de la punta a la base; lo que sobra alarga las filas de arriba
    const n = Math.floor(Math.sqrt(total));
    const lens = Array.from({ length: n }, (_, i) => 2 * (n - 1 - i) + 1);   // de la base a la punta
    // lo que sobra se agrega de la punta hacia abajo: así entre fila y fila nunca hay un salto de más de una casilla
    for (let i = n - 1, extra = total - n * n; extra > 0; i = i ? i - 1 : n - 1, extra--) lens[i]++;
    rows = n;
    cols = lens[0];
    lens.forEach((len, r) => {
      const left = (cols - len) / 2;
      for (let c = 0; c < len; c++) {
        xy.push([left + (r % 2 ? len - 1 - c : c), r]);
        band.push(r);
      }
    });
  }
  const index = new Map();
  for (let i = 1; i <= total; i++) index.set(`${xy[i][0] * 2}:${xy[i][1]}`, i);
  // casilla en (x, y): exacta o, en filas desfasadas, la que quede a media casilla
  const at = (x, y) => index.get(`${Math.round(x * 2)}:${y}`)
    ?? index.get(`${Math.round(x * 2) - 1}:${y}`) ?? index.get(`${Math.round(x * 2) + 1}:${y}`) ?? null;
  const g = { shape, path, total, cols, rows, xy, band, at };
  gridCache.set(key, g);
  return g;
}

export const PLAYER_COLORS = [
  { name: 'Rojo',     hex: 0xe63946, css: '#e63946' },
  { name: 'Azul',     hex: 0x3a86ff, css: '#3a86ff' },
  { name: 'Verde',    hex: 0x2ec27e, css: '#2ec27e' },
  { name: 'Amarillo', hex: 0xffc300, css: '#ffc300' },
  { name: 'Morado',   hex: 0x9b5de5, css: '#9b5de5' },
  { name: 'Naranja',  hex: 0xff7a1a, css: '#ff7a1a' },
  { name: 'Rosa',     hex: 0xff5fa2, css: '#ff5fa2' },
  { name: 'Cian',     hex: 0x00c2d1, css: '#00c2d1' },
  { name: 'Blanco',   hex: 0xf2efe6, css: '#f2efe6' },
  { name: 'Negro',    hex: 0x2b2b35, css: '#2b2b35' },
  { name: 'Café',     hex: 0x8d5a3b, css: '#8d5a3b' },
  { name: 'Lima',     hex: 0xa7d129, css: '#a7d129' },
];

export const MAX_PLAYERS = 8;

/**
 * Nombres de los bots (en línea y en este dispositivo). El primero siempre es "bot 1 tu padre";
 * hay 7 para que alcancen con 8 jugadores (1 humano + 7 bots).
 */
export const BOT_NAMES = ['bot 1 tu padre', 'botMaster', 'madBot', 'botKiller', 'noobBot', 'botZilla', 'chatBot'];
/** Nombre del bot número k (0 = el primero). */
export const botName = k => BOT_NAMES[k] ?? `Bot ${k + 1}`;

// Tipos de ficha que puede elegir cada jugador (las figuras 3D están en pawn.js)
export const PIECES = {
  pawn:   { name: 'Ficha',   glyph: '♟' },
  rook:   { name: 'Torre',   glyph: '♜' },
  knight: { name: 'Caballo', glyph: '♞' },
  bishop: { name: 'Alfil',   glyph: '♝' },
  queen:  { name: 'Reina',   glyph: '♛' },
  king:   { name: 'Rey',     glyph: '♚' },
};
export const PIECE_KEYS = Object.keys(PIECES);
export const validPiece = k => (PIECE_KEYS.includes(k) ? k : 'pawn');
export const validColor = c => (Number.isInteger(c) && c >= 0 && c < PLAYER_COLORS.length ? c : null);

const luminance = hex => 0.2126 * ((hex >> 16) & 255) / 255 + 0.7152 * ((hex >> 8) & 255) / 255 + 0.0722 * (hex & 255) / 255;

/**
 * Insignia HTML: la figura de la ficha sobre un círculo del color del jugador.
 * color: índice de PLAYER_COLORS o el objeto de color.
 */
export function pieceBadge(color, piece, cls = '') {
  const c = typeof color === 'number' ? (PLAYER_COLORS[color] || PLAYER_COLORS[0]) : color;
  const fg = luminance(c.hex) > 0.62 ? '#1f2340' : '#ffffff';
  const p = PIECES[validPiece(piece)];
  return `<span class="pbadge ${cls}" style="background:${c.css};color:${fg}" title="${c.name} · ${p.name}">${p.glyph}</span>`;
}

/** Primer color libre (que no esté en `taken`), empezando por `preferred` si se puede. */
export function freeColor(taken, preferred = null) {
  if (preferred != null && !taken.has(preferred)) return preferred;
  for (let i = 0; i < PLAYER_COLORS.length; i++) if (!taken.has(i)) return i;
  return 0;
}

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
 *   (orden al azar). Esas 3 son adicionales: en 150 hay 16 escaleras, 16 serpientes y 9 tuberías (7.5 → 8, más 1).
 */
/* =========================================================
   Contenido del tablero (predeterminado o personalizado)
   ========================================================= */
// per100: cantidad predeterminada por cada 100 casillas (en 200 es el doble y en 300 el triple)
// max100: tope por cada 100 · cells: casillas que ocupa cada una · extra: las que agrega la zona final (siempre)
export const BOARD_ITEMS = [
  { key: 'snakes',  icon: '🐍', name: 'Serpientes',    per100: 10, max100: 15, cells: 2, extra: 1 },
  { key: 'ladders', icon: '🪜', name: 'Escaleras',     per100: 10, max100: 15, cells: 2, extra: 1 },
  { key: 'pipes',   icon: '🧪', name: 'Tuberías',      per100: 5,  max100: 10, cells: 1, extra: 1 },
  { key: 'mystery', icon: '❓', name: 'Misteriosas',   per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'frogs',   icon: '🐸', name: 'Ranitas',       per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'robots',  icon: '🤖', name: 'Ranitas robot', per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'spoons',  icon: '🥄', name: 'Cucharas',      per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'cannons', icon: '💣', name: 'Cañones',       per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'rockets', icon: '🚀', name: 'Cohetes',       per100: 5,  max100: 10, cells: 1, extra: 0 },
  { key: 'hooks',   icon: '⛓️', name: '¡Ven aquí!',    per100: 3,  max100: 8,  cells: 1, extra: 0 },
  { key: 'bowls',   icon: '🎳', name: 'Boleras',       per100: 3,  max100: 8,  cells: 1, extra: 0 },
];

/** Cantidad predeterminada de un tipo para un tablero de `total` casillas. */
export const itemDefault = (item, total) => Math.round(item.per100 * total / 100);

/** Cantidades predeterminadas para un tablero (sin contar los extra de la zona final). */
export const defaultCounts = total =>
  Object.fromEntries(BOARD_ITEMS.map(i => [i.key, itemDefault(i, total)]));

export const itemMax = (item, total) => Math.max(Math.round(item.max100 * total / 100), itemDefault(item, total));

/** Casillas que ocuparía ese contenido (incluye la zona final, la casilla 1 y la meta). */
export const cellsNeeded = counts =>
  BOARD_ITEMS.reduce((s, i) => s + i.cells * ((counts[i.key] ?? 0) + i.extra), 0) + 3;

/** Máximo de casillas especiales que caben (deja aire para que el generador las acomode). */
export const cellsAvailable = total => Math.floor(total * 0.9);

/** Limpia unas cantidades personalizadas: enteros entre 1 y el tope de cada tipo. */
export function sanitizeCounts(total, counts) {
  const def = defaultCounts(total);
  return Object.fromEntries(BOARD_ITEMS.map(i => {
    const v = Math.round(Number(counts?.[i.key]));
    return [i.key, Number.isFinite(v) ? Math.min(Math.max(1, v), itemMax(i, total)) : def[i.key]];
  }));
}

/**
 * Genera una distribución aleatoria del tablero.
 * counts (opcional): cantidades personalizadas { snakes, ladders, pipes, mystery, frogs, robots, spoons, cannons, rockets };
 * a cada una se le suman las de la zona final.
 */
export function generateLayout(total, counts = null, shape = 'vertical', path = 'zigzag') {
  path = validPath(path, shape);
  shape = validShape(shape);
  if (!PATH_SHAPES.includes(shape)) path = 'zigzag';
  const N = counts ? sanitizeCounts(total, counts) : defaultCounts(total);
  const seed = RANDOM_SHAPES.includes(shape) ? 1 + Math.floor(Math.random() * 2e9) : 0;
  const G = boardGrid(total, shape, seed, path);
  const { cols, rows } = G;
  const rowOf = n => G.xy[n][1];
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
  const nLadders = N.ladders + 1;   // +1 = la de la zona final
  const nSnakes = N.snakes + 1;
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

  /**
   * Reparte `count` casillas de un tipo en bloques de 50 (mitad y mitad en el de 100),
   * para que no se amontonen en una sola parte del tablero.
   */
  const spread = (list, count, lo, hi) => {
    const blocks = [];
    for (let start = 1; start <= total; start += 50) {
      const a = Math.max(lo, start), b = Math.min(hi, start + 49);
      if (a <= b) blocks.push([a, b]);
    }
    const quota = blocks.map(() => Math.floor(count / blocks.length));
    shuffle(blocks.map((_, i) => i)).slice(0, count % blocks.length).forEach(i => quota[i]++);
    const place = (a, b, n) => {
      let placed = 0, tries = 0;
      while (placed < n && tries++ < 3000) {
        const c = rnd(a, b);
        if (used.has(c) || list.some(x => Math.abs(x - c) < 3)) continue;
        list.push(c);
        used.add(c);
        placed++;
      }
      return n - placed;   // las que no cupieron
    };
    let missing = 0;
    blocks.forEach(([a, b], i) => { missing += place(a, b, quota[i]); });
    if (missing) missing = place(lo, hi, missing);   // si un bloque se llenó, van a donde quepan
    // tablero muy lleno: se ignora la separación entre casillas del mismo tipo
    for (let c = lo; missing > 0 && c <= hi; c++) {
      if (!used.has(c)) { list.push(c); used.add(c); missing--; }
    }
    list.sort((x, y) => x - y);
  };

  // ---- tuberías: 10 por cada 100 (+1 de la zona final) ----
  spread(pipes, N.pipes, 4, total - 5);

  // ---- casillas misteriosas ❓ ----
  spread(mystery, N.mystery, 5, total - 6);

  // ---- casillas de ranita 🐸 ----
  const frogs = [];
  spread(frogs, N.frogs, 5, total - 6);

  // ---- ranitas robot 🤖: 2 por cada 5 ranitas (tú eliges a dónde brincar) ----
  const robots = [];
  spread(robots, N.robots, 5, total - 6);

  // ---- casillas de cuchara 🥄 (catapulta) ----
  const spoons = [];
  spread(spoons, N.spoons, 5, total - 6);

  // ---- cañones 💣: 2 por cada 5 cucharas ----
  const cannons = [];
  spread(cannons, N.cannons, 5, total - 6);
  const rockets = [];
  spread(rockets, N.rockets, 5, total - 6);
  const hooks = [];
  spread(hooks, N.hooks, 5, total - 6);
  // ---- casa bolera 🎳 ----
  const bowls = [];
  spread(bowls, N.bowls, 5, total - 6);

  return { total, shape, path, seed, cols, rows, ladders, snakes, pipes, mystery, frogs, spoons, robots, cannons, rockets, hooks, bowls };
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
    desc: 'El ganador avanza la diferencia entre los dados y el perdedor queda congelado de 2 a 6 turnos.',
  },
  bat: {
    icon: '🏏', title: 'Batazo',
    desc: 'El ganador le da un batazo al perdedor: sale volando de 10 a 20 casillas para atrás y queda aturdido.',
  },
};
/** Congelado ❄️ (perder el duelo de Congelado): turnos sin jugar. */
export const FREEZE_TURNS = [2, 6];
/** Sin duelo porque uno está aturdido o congelado: 70% de que el que llegó "se pase de Brga" y le dé un batazo. */
export const NO_DUEL_BAT = 0.7;

/** Máximo de dados según el tamaño del tablero: 150 → 1, 250 → 2, 350 → 3. */
export const maxDiceFor = total => Math.max(1, Math.floor(total / 100));

// Eventos de las casillas misteriosas ❓
export const MYSTERY_EVENTS = {
  shuffle: { icon: '🔀', title: 'Revolución', desc: 'Todos los jugadores cambian de lugar al azar.' },
  swap: { icon: '🔄', title: 'Cambio de lugares', desc: 'Dos jugadores al azar intercambian sus posiciones.' },
  swapMe: { icon: '🎯', title: 'El destino elige', desc: 'Una ruleta elige a un jugador y tú intercambias tu lugar con él.' },
  allTo: { icon: '🌋', title: '¡Todos a…!', desc: 'Todos los jugadores van a la salida, a la mitad o casi a la meta.' },
  rocket: { icon: '🚀', title: 'Cohete', desc: 'Sales disparado hasta quedar justo detrás del líder. Si tú vas primero, avanzas 10.' },
  frog: { icon: '🐸', title: '¡Ranita!', desc: 'Brinco de ranita. Si es para todos: todos vienen a esta casilla y brincan desde aquí.' },
  forward: { icon: '⏩', title: '¡Adelante!', desc: 'Una ruleta elige a un jugador y avanza lo que salga en el dado.' },
  back: { icon: '⏪', title: '¡Para atrás!', desc: 'Una ruleta elige a un jugador y retrocede lo que salga en el dado.' },
  comeHere: { icon: '⛓️', title: '¡Ven aquí!', desc: 'La cadena de ¡Ven aquí! Si es para todos: te los traes a todos y los bateas a todos.' },
  cannon: { icon: '💣', title: 'Cañón', desc: 'El cañón. Si es para todos: le disparas a todos (50% de quedar aturdido 1 turno).' },
  spoon: { icon: '🥄', title: 'Cuchara', desc: 'La cuchara-catapulta. Si es para todos: lanza a todos a lugares al azar.' },
  robot: { icon: '🤖', title: 'Ranita robot', desc: 'La ranita robot. Si es para todos: cada uno brinca solo a su mejor lugar.' },
  bomb: { icon: '🧨', title: 'Bomba', desc: 'La bomba con cables. Si es para todos: a cada quien le sale una (si explota, 50% de quedar aturdido 1 turno).' },
  pipe: { icon: '🧪', title: 'Tubería', desc: 'La tubería. Si es para todos: todos salen por tuberías al azar.' },
  bowl: { icon: '🎳', title: 'Bolera', desc: 'La casa bolera. Si es para todos: acomodas a todos en fila y les tiras la bola (sólo 5% la esquiva).' },
  missiles: { icon: '🎆', title: 'Misiles', desc: 'Como en la casilla de cohete: ruleta de lanzamiento y misiles por el tablero.' },
};

/**
 * Efectos de casilla que puede sacar la caja ❓: una segunda ruleta dice para quién es
 * (un jugador lo hace como si hubiera caído en esa casilla) o "👥 Todos".
 */
export const MYSTERY_FX = ['frog', 'comeHere', 'cannon', 'spoon', 'robot', 'bomb', 'pipe', 'bowl'];
/** Efectos para todos que aturden: 50% de quedar aturdido y sólo 1 turno (para que el que lo invocó no se quede jugando solo). */
export const ALL_STUN_CHANCE = 0.5;
export const ALL_STUN_TURNS = 1;

// Casa bolera 🎳: una bola de boliche recorre una línea recta del tablero
export const BOWL_DODGE = 0.5;        // en la casilla: 50% de esquivarla (se hace a un lado)
export const BOWL_DODGE_ALL = 0.05;   // para todos (desde ❓): sólo 5%
export const BOWL_JUMPS = [2, 4];     // al que le pega sale volando de 2 a 4 casillas
export const BOWL_STUN = [2, 4];      // y queda aturdido de 2 a 4 turnos (como la explosión)
export const BOWL_STUN_ALL = [0, 1];  // para todos: de 0 a 1 turno

// ¡Ven aquí! ⛓️: la cadena agarra a un jugador (tú eliges o al azar) y lo trae a tu casilla
export const HOOK_EFFECTS = {
  pull: { icon: '⛓️', title: '¡Ven aquí!', desc: 'Te lo traes a tu casilla… ¡y a pelear!' },
  bat: { icon: '🏏', title: '¡Batazo!', desc: 'Te lo traes y lo mandas volando para atrás de un batazo.' },
};
/** Batazo: cuántas casillas para atrás (contadas desde la casilla de quien batea) sale volando. */
export const BAT_BACK = [10, 20];
/** Batazo: queda aturdido de 1 a 3 turnos… salvo un 10% de las veces, que lo resiste como campeón. */
export const BAT_STUN = [1, 3];
export const BAT_RESIST = 0.1;

/**
 * Aturdido (o congelado) = quieto: si lo mandan a otra casilla, ahí sólo le afectan
 * la serpiente, la ranita normal y la tubería. Esto es lo que NO hace nada (para el aviso).
 */
export const STUN_BLOCKED = {
  ladder: '🪜 escalera', spoon: '🥄 cuchara', robot: '🤖 ranita robot', cannon: '💣 cañón',
  rocket: '🚀 cohete', hook: '⛓️ ¡ven aquí!', mystery: '❓ casilla misteriosa',
  bowl: '🎳 bolera', bomb: '🧨 bomba',
};

export const HOOK_MODES = {
  pick: { icon: '🫵', title: 'Tú eliges', desc: 'Tú escoges a quién te traes con la cadena.' },
  random: { icon: '🎲', title: 'Al azar', desc: 'La cadena agarra a un jugador al azar.' },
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

// Cañón 💣: la ruleta elige uno de estos dos disparos
export const CANNON_MODES = {
  aim: { icon: '🎯', title: 'Tú apuntas', desc: 'Tú eliges a qué jugador dispararle: queda aturdido 2 turnos.' },
  launch: { icon: '💨', title: 'Disparo al rival', desc: 'Te dispara a la casilla de otro jugador… ¡y se arma el duelo!' },
  ball: { icon: '💣', title: 'Bala rebotadora', desc: 'La bala rebota 5 veces por el tablero: a quien le pegue en el último rebote queda aturdido 2 turnos.' },
  shoot: { icon: '💥', title: 'Bala directa', desc: 'El cañón le dispara a un jugador al azar: queda aturdido 2 turnos.' },
};
export const CANNON_BOUNCES = 5;
export const CANNON_FREEZE = 2;      // turnos que queda aturdido a quien le pega una bala
export const CANNON_DODGE = 0.1;     // 10%: el jugador esquiva la bala directa (si no está aturdido)
export const CANNON_CHOOSE = 0.55;   // 55%: el jugador elige a quién dispararle; 45%: disparo al azar
export const CANNON_AIM = 0.55;      // probabilidad de que el último rebote vaya hacia un jugador

// Bomba escondida 💣: en casillas sin efecto, a veces hay una bomba
export const BOMB_CHANCE = 0.2;      // 20% al caer en una casilla normal
export const BOMB_WIRES = [2, 5];    // la bomba trae de 2 a 5 cables (hay que cortar los buenos)
export const BOMB_MAX_JUMPS = 3;     // te lanza de 1 a 3 casillas a la redonda
export const BOMB_STUN = [2, 4];     // y quedas aturdido de 2 a 4 turnos

// Día de suerte 🍀: al terminar el movimiento en una casilla, 0.01% de que te toque un tiro extra
export const LUCKY_CHANCE = 0.0001;

// Cohete 🚀: cae en cualquier parte del tablero y aturde a todos en una zona cuadrada
export const ROCKET_AREA = [2, 5];   // de 2×2 a 5×5 casillas
export const ROCKET_STUN = [1, 5];
/** Ruleta del cohete: qué tipo de lanzamiento sale (weight = probabilidad relativa). */
export const ROCKET_MODES = {
  random: { icon: '🎲', title: 'Lanzamiento al azar', desc: 'Una ruleta de países decide si salen 1, 2 o 3 misiles a cualquier parte.', weight: 45 },
  guided: { icon: '🎯', title: 'Misiles dirigidos', desc: 'De 1 a 3 misiles directo a donde están los jugadores.', weight: 35 },
  oops: { icon: '😬', title: '¡UPS!', desc: 'Se le fue la mano al del botón: salen un montón de misiles al azar.', weight: 20 },
};
/** Lanzamiento al azar: cada país es un número de misiles. */
export const ROCKET_COUNTRIES = [
  { flag: '🇰🇵', name: 'Corea del Norte', count: 1 },
  { flag: '🇷🇺', name: 'Rusia', count: 2 },
  { flag: '🇺🇸', name: 'Estados Unidos', count: 3 },
];
export const ROCKET_GUIDED = [1, 3];   // misiles dirigidos
export const ROCKET_OOPS = [4, 6];     // ¡UPS!: misiles al azar   // cada jugador en la zona: de 1 a 5 turnos (al azar)

export const MYSTERY_ZONES = ['🏁 Salida', '⛰️ Mitad', '🏆 Casi meta'];

// Reacciones rápidas durante la partida
export const REACTION_EMOJIS = ['😂', '😡', '😭', '😎', '🥄', '❓'];
export const REACTION_PHRASES = ['Chingadamadre contigo', 'CALAJO', 'JIJIJIJA', 'ahhhh te mamaste',
  'SPTM' , 'NOOOMBREEEEE LOCO', 'APOCOSI MUI BRGA'
];
export const REACTION_MAX = 40;
/** Mensajes personalizados que cada jugador guarda en su perfil para el chat. */
export const MY_PHRASES_MAX = 10;
