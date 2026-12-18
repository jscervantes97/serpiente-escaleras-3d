import * as THREE from 'three';
import { CELL, TILE_TOP, PIPE_H, SNAKE_COLORS, boardGrid } from './config.js';
import { tween, ease } from './utils.js';

// Cuchara-catapulta: altura del fulcro y ángulos del brazo (eje X; positivo = cucharón abajo)
const SPOON_PIVOT_Y = 0.24;
const SPOON_REST = 0.2;
const SPOON_LOADED = 0.3;
const SPOON_FIRED = -1.75;
const SPOON_BIG = 1.8;      // tamaño de la cuchara mientras lanza

/** Opacidad de escaleras y serpientes cuando nadie las está usando. */
// en reposo el cuerpo de escaleras y serpientes no se dibuja (sólo sus puntas): el juego corre más ligero
export const IDLE_OPACITY = 0;

/** Desplazamiento para que varias fichas quepan en una misma casilla. */
export function slotOffset(index, count) {
  if (count <= 1) return new THREE.Vector3();
  if (count <= 4) {
    const d = 0.22;
    const slots = [[-d, -d], [d, d], [d, -d], [-d, d]];
    const [x, z] = slots[index % 4];
    return new THREE.Vector3(x, 0, z);
  }
  // 5 a 8 fichas: rejilla de 3x3 (se enciman un poquito)
  const d = 0.29;
  const slots = [[-d, -d], [0, -d], [d, -d], [-d, 0], [d, 0], [-d, d], [0, d], [d, d]];
  const [x, z] = slots[index % 8];
  return new THREE.Vector3(x, 0, z);
}

/** Lugar fijo de cada jugador en la zona de salida (círculo de 8). */
export function startSlot(index) {
  const a = (index / 8) * Math.PI * 2 + Math.PI / 8;
  return new THREE.Vector3(Math.cos(a) * 0.82, 0, Math.sin(a) * 0.82);
}

/**
 * Tablero 3D. Recibe un layout generado por generateLayout():
 * { total, cols, rows, ladders, snakes, pipes }
 */
export class Board {
  constructor(scene, layout) {
    this.scene = scene;
    this.layout = layout;
    this.total = layout.total;
    this.grid = boardGrid(layout.total, layout.shape, layout.seed, layout.path);
    this.shape = this.grid.shape;
    this.cols = this.grid.cols;
    this.rows = this.grid.rows;
    this.halfX = (this.cols - 1) / 2;
    this.halfZ = (this.rows - 1) / 2;

    this.group = new THREE.Group();
    scene.add(this.group);
    this.tiles = [];        // meshes de casillas (para raycast)
    this.tileMats = {};     // n -> material superior
    this.ladders = {};      // inicio -> { to, curve, length }
    this.ladderFrom = {};   // destino -> inicio (para marcar en la casilla de llegada de dónde viene)
    Object.entries(layout.ladders).forEach(([a, b]) => { this.ladderFrom[+b] = +a; });
    this.snakes = {};       // cabeza -> { to, curve, length }
    this.pipes = {};        // casilla -> { group }
    this.pipeSet = new Set(layout.pipes);
    this.mysterySet = new Set(layout.mystery || []);
    this.mysterySprites = [];
    this.frogSet = new Set(layout.frogs || []);
    this.frogs = {};        // casilla -> grupo 3D de la ranita
    this.spoonSet = new Set(layout.spoons || []);
    this.robotSet = new Set(layout.robots || []);
    this.cannonSet = new Set(layout.cannons || []);
    this.cannons = {};      // casilla -> { group (gira), barrel (se inclina), muzzle }
    this.rocketSet = new Set(layout.rockets || []);
    this.hookSet = new Set(layout.hooks || []);
    this.bowlSet = new Set(layout.bowls || []);
    this.rockets = {};      // casilla -> grupo del cohete (se esconde mientras vuela)
    this.previewCells = []; // casillas iluminadas por la vista previa de la ranita robot
    this.spoons = {};       // casilla -> { group (gira para apuntar), arm (pivote), bowl }
    this.tongues = [];

    this.buildBase();
    this.buildTiles();
    this.buildStartPad();
    Object.entries(layout.ladders).forEach(([a, b]) => this.buildLadder(+a, +b));
    Object.entries(layout.snakes).forEach(([a, b], i) => this.buildSnake(+a, +b, i));
    layout.pipes.forEach(n => this.buildPipe(n));
    (layout.mystery || []).forEach(n => this.buildMystery(n));
    (layout.frogs || []).forEach(n => this.buildFrog(n));
    (layout.spoons || []).forEach(n => this.buildSpoon(n));
    (layout.robots || []).forEach(n => this.buildFrog(n, true));
    (layout.cannons || []).forEach(n => this.buildCannon(n));
    (layout.rockets || []).forEach(n => this.buildRocket(n));
    (layout.hooks || []).forEach(n => this.buildHook(n));
    (layout.bowls || []).forEach(n => this.buildBowl(n));
  }

  /* ---------------- Coordenadas ---------------- */
  cellToRowCol(n) {
    const [col, row] = this.grid.xy[n];
    return { row, col, band: this.grid.band[n] };
  }

  /** Centro de la casilla sobre la loseta (la 0 es la zona de salida). */
  tilePosition(n) {
    if (n <= 0) {
      // la salida va antes de la casilla 1, del lado contrario a la casilla 2 (afuera del tablero)
      const [x, y] = this.grid.xy[1];
      const [x2, y2] = this.grid.xy[2];
      const len = Math.hypot(x - x2, y - y2) || 1;
      const dx = (x - x2) / len, dy = (y - y2) / len;
      return new THREE.Vector3((x + dx * 2.35 - this.halfX) * CELL, 0.06, (this.halfZ - y - dy * 2.35) * CELL);
    }
    const { row, col } = this.cellToRowCol(n);
    return new THREE.Vector3((col - this.halfX) * CELL, TILE_TOP, (this.halfZ - row) * CELL);
  }

  /** Donde se paran las fichas (encima de la tubería si hay una). */
  cellPosition(n) {
    const p = this.tilePosition(n);
    if (this.pipeSet.has(n)) p.y += PIPE_H;
    return p;
  }

  /* ---------------- Base y mesa ---------------- */
  buildBase() {
    const w = this.cols * CELL + 0.8;
    const d = this.rows * CELL + 0.8;
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.7 });
    if (this.shape === 'triangle') this.buildPyramidBase(wood);
    else if (['vertical', 'horizontal', 'square'].includes(this.shape)) this.buildBoxBase(w, d, wood);
    else this.buildRunsBase(wood, this.shape === 'treasure' ? 0.2 : 0.4);

    const table = new THREE.Mesh(
      new THREE.CircleGeometry(Math.max(22, Math.max(this.rows, this.cols) * 0.75 + 10), 72),
      new THREE.MeshStandardMaterial({ color: 0x24456b, roughness: 0.95 })
    );
    table.rotation.x = -Math.PI / 2;
    table.position.y = -0.5;
    table.receiveShadow = true;
    this.group.add(table);
  }

  /** Base escalonada (pirámide) para el tablero en triángulo. */
  buildPyramidBase(wood) {
    const pad = 0.4;
    const rows = [];
    for (let n = 1; n <= this.total; n++) {
      const [x, y] = this.grid.xy[n];
      const r = rows[y] || (rows[y] = { lo: x, hi: x });
      r.lo = Math.min(r.lo, x); r.hi = Math.max(r.hi, x);
    }
    const X = x => (x - this.halfX) * CELL;
    const Y = y => (y - this.halfZ) * CELL;   // en la figura: hacia arriba = hacia el fondo
    const shape = new THREE.Shape();
    shape.moveTo(X(rows[0].lo - 0.5) - pad, Y(-0.5) - pad);
    shape.lineTo(X(rows[0].hi + 0.5) + pad, Y(-0.5) - pad);
    rows.forEach((r, y) => {   // lado derecho, de abajo hacia arriba
      const top = y === rows.length - 1 ? Y(y + 0.5) + pad : Y(y + 0.5);
      shape.lineTo(X(r.hi + 0.5) + pad, y ? Y(y - 0.5) : Y(-0.5) - pad);
      shape.lineTo(X(r.hi + 0.5) + pad, top);
    });
    for (let y = rows.length - 1; y >= 0; y--) {   // lado izquierdo, de arriba hacia abajo
      const r = rows[y];
      const top = y === rows.length - 1 ? Y(y + 0.5) + pad : Y(y + 0.5);
      shape.lineTo(X(r.lo - 0.5) - pad, top);
      shape.lineTo(X(r.lo - 0.5) - pad, y ? Y(y - 0.5) : Y(-0.5) - pad);
    }
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false });
    const base = new THREE.Mesh(geo, wood);
    base.rotation.x = -Math.PI / 2;
    base.position.y = -0.5;
    base.receiveShadow = true;
    base.castShadow = true;
    this.group.add(base);
  }

  /** Base que sigue la figura: una tabla por cada tramo de casillas seguidas en una fila. */
  buildRunsBase(wood, pad) {
    const rows = new Map();
    for (let n = 1; n <= this.total; n++) {
      const [x, y] = this.grid.xy[n];
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push(x);
    }
    rows.forEach((xs, y) => {
      xs.sort((a, b) => a - b);
      let a = xs[0];
      for (let i = 1; i <= xs.length; i++) {
        if (i < xs.length && xs[i] - xs[i - 1] <= 1) continue;
        const b = xs[i - 1];
        const m = new THREE.Mesh(new THREE.BoxGeometry((b - a + 1) * CELL + pad * 2, 0.5, CELL + pad * 2), wood);
        m.position.set(((a + b) / 2 - this.halfX) * CELL, -0.25, (this.halfZ - y) * CELL);
        m.receiveShadow = true;
        m.castShadow = true;
        this.group.add(m);
        if (i < xs.length) a = xs[i];
      }
    });
  }

  buildBoxBase(w, d, wood) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, d), wood);
    base.position.y = -0.25;
    base.receiveShadow = true;
    base.castShadow = true;
    this.group.add(base);

    const trimMat = new THREE.MeshStandardMaterial({ color: 0xd4a373, roughness: 0.4, metalness: 0.3 });
    const t = 0.12;
    const frame = [
      [w, t, t, 0, d / 2], [w, t, t, 0, -d / 2],
      [t, t, d, w / 2, 0], [t, t, d, -w / 2, 0],
    ];
    frame.forEach(([fw, fh, fd, x, z]) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(fw + t, fh, fd + t), trimMat);
      m.position.set(x, 0.02, z);
      m.castShadow = true;
      this.group.add(m);
    });
  }

  /* ---------------- Casillas ---------------- */
  makeTileTexture(n, band, col, row) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const hue = (band * 36 + 10) % 360;   // franja de color: la fila, o la vuelta del caracol
    const dark = (row + Math.floor(col)) % 2 === 0;
    g.fillStyle = dark ? `hsl(${hue}, 72%, 68%)` : `hsl(${hue}, 65%, 88%)`;
    g.fillRect(0, 0, 128, 128);
    // relieve: luz arriba a la izquierda, sombra abajo a la derecha
    const shine = g.createLinearGradient(0, 0, 128, 128);
    shine.addColorStop(0, 'rgba(255,255,255,0.35)');
    shine.addColorStop(0.45, 'rgba(255,255,255,0)');
    shine.addColorStop(1, 'rgba(0,0,0,0.12)');
    g.fillStyle = shine;
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = `hsla(${hue}, 50%, 30%, 0.35)`;
    g.lineWidth = 6;
    g.strokeRect(3, 3, 122, 122);

    g.fillStyle = `hsl(${hue}, 45%, 22%)`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (this.mysterySet.has(n)) {
      // casilla misteriosa: morada con un gran "?"
      const grad = g.createLinearGradient(0, 0, 128, 128);
      grad.addColorStop(0, '#5b2bd6');
      grad.addColorStop(1, '#b05cff');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 6;
      g.strokeRect(5, 5, 118, 118);
      g.fillStyle = '#ffffff';
      g.font = 'bold 84px Fredoka, sans-serif';
      g.fillText('?', 64, 70);
      g.font = 'bold 20px Fredoka, sans-serif';
      g.textAlign = 'left';
      g.fillText(String(n), 10, 18);
    } else if (this.robotSet.has(n)) {
      // casilla de ranita robot: placa de metal con circuitos
      const grad = g.createLinearGradient(0, 0, 128, 128);
      grad.addColorStop(0, '#8a96a8');
      grad.addColorStop(1, '#4a5566');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(120, 255, 200, 0.75)';
      g.lineWidth = 3;
      [[10, 30, 50, 30, 50, 12], [118, 40, 90, 40, 90, 14], [14, 96, 40, 96, 40, 118], [114, 92, 92, 92, 92, 116]].forEach(([a, b, c, d, e, f]) => {
        g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.lineTo(e, f); g.stroke();
        g.fillStyle = 'rgba(120, 255, 200, 0.9)';
        g.beginPath(); g.arc(e, f, 4, 0, Math.PI * 2); g.fill();
      });
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 4;
      g.strokeRect(6, 6, 116, 116);
      g.fillStyle = '#ffffff';
      g.font = 'bold 40px Fredoka, sans-serif';
      g.fillText(String(n), 64, 66);
      g.font = 'bold 18px Fredoka, sans-serif';
      g.fillStyle = '#b8ffe6';
      g.fillText('ROBOT', 64, 100);
    } else if (this.cannonSet.has(n)) {
      // casilla de cañón: arena con una diana
      g.fillStyle = '#e8cf9a';
      g.fillRect(0, 0, 128, 128);
      [[54, '#c0392b'], [40, '#f4ead5'], [26, '#c0392b'], [12, '#f4ead5']].forEach(([r, c]) => {
        g.fillStyle = c;
        g.beginPath(); g.arc(64, 64, r, 0, Math.PI * 2); g.fill();
      });
      g.fillStyle = '#2b2b35';
      g.font = 'bold 30px Fredoka, sans-serif';
      g.fillText(String(n), 64, 66);
    } else if (this.bowlSet.has(n)) {
      // casa bolera: duela de madera de pista con flechitas y canaletas
      const grad = g.createLinearGradient(0, 0, 128, 0);
      grad.addColorStop(0, '#c98d4e');
      grad.addColorStop(0.5, '#e8b97a');
      grad.addColorStop(1, '#c98d4e');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(120, 70, 30, 0.35)';
      g.lineWidth = 2;
      for (let x = 16; x < 128; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 128); g.stroke(); }
      g.fillStyle = '#3a2a4a';
      g.fillRect(0, 0, 9, 128);
      g.fillRect(119, 0, 9, 128);   // canaletas
      g.fillStyle = '#b3261e';
      [[40, 80], [64, 70], [88, 80]].forEach(([x, y]) => { g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x + 6, y + 4); g.lineTo(x - 6, y + 4); g.closePath(); g.fill(); });
      g.fillStyle = '#2b1a0e';
      g.font = 'bold 30px Fredoka, sans-serif';
      g.fillText(String(n), 64, 104);
    } else if (this.hookSet.has(n)) {
      // casilla de "¡Ven aquí!": fondo de fuego con eslabones
      const grad = g.createRadialGradient(64, 64, 8, 64, 64, 80);
      grad.addColorStop(0, '#ffb347');
      grad.addColorStop(0.55, '#d9480f');
      grad.addColorStop(1, '#5a1a06');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(40, 30, 30, 0.75)';
      g.lineWidth = 6;
      for (let k = 0; k < 4; k++) {   // cadena en diagonal
        g.save();
        g.translate(22 + k * 26, 22 + k * 26);
        g.rotate(Math.PI / 4 + (k % 2) * Math.PI / 2);
        g.beginPath(); g.ellipse(0, 0, 14, 8, 0, 0, Math.PI * 2); g.stroke();
        g.restore();
      }
      g.fillStyle = '#fff4d6';
      g.font = 'bold 30px Fredoka, sans-serif';
      g.fillText(String(n), 64, 104);
    } else if (this.rocketSet.has(n)) {
      // casilla de cohete: cielo de noche con estrellas
      const grad = g.createLinearGradient(0, 0, 0, 128);
      grad.addColorStop(0, '#13163a');
      grad.addColorStop(1, '#3b2a6b');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      g.fillStyle = 'rgba(255,255,255,0.85)';
      [[18, 20], [104, 16], [30, 60], [96, 54], [16, 104], [110, 100], [64, 14], [74, 108]].forEach(([x, y], i) => {
        g.beginPath(); g.arc(x, y, i % 3 ? 1.6 : 2.6, 0, Math.PI * 2); g.fill();
      });
      g.strokeStyle = 'rgba(255, 200, 90, 0.8)';
      g.lineWidth = 4;
      g.strokeRect(6, 6, 116, 116);
      g.fillStyle = '#ffd166';
      g.font = 'bold 30px Fredoka, sans-serif';
      g.fillText(String(n), 64, 102);
    } else if (this.spoonSet.has(n)) {
      // casilla de cuchara: mantel a cuadros rojo y blanco
      g.fillStyle = '#fff6ea';
      g.fillRect(0, 0, 128, 128);
      g.fillStyle = 'rgba(214, 40, 40, 0.55)';
      for (let i = 0; i < 8; i++) {
        g.fillRect(i * 16, 0, 8, 128);
        g.fillRect(0, i * 16, 128, 8);
      }
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.beginPath(); g.arc(64, 104, 18, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#7a1010';
      g.font = 'bold 26px Fredoka, sans-serif';
      g.fillText(String(n), 64, 106);
    } else if (this.frogSet.has(n)) {
      // casilla de ranita: agua con un nenúfar
      g.fillStyle = '#2b9fd6';
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 3;
      [[30, 30, 14], [98, 100, 12], [100, 28, 9]].forEach(([x, y, r]) => {
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
      });
      g.fillStyle = '#3fbf4f';
      g.beginPath();
      g.moveTo(64, 64);
      g.arc(64, 64, 50, -Math.PI / 2 + 0.35, Math.PI * 1.5 - 0.05);
      g.closePath();
      g.fill();
      g.strokeStyle = '#2a8a37';
      g.lineWidth = 3;
      g.stroke();
      g.fillStyle = '#ffffff';
      g.font = 'bold 30px Fredoka, sans-serif';
      g.fillText(String(n), 64, 98);
    } else if (n === this.total) {
      g.font = 'bold 64px Fredoka, sans-serif';
      g.fillText('★', 64, 50);
      g.font = 'bold 26px Fredoka, sans-serif';
      g.fillText('META', 64, 100);
    } else if (n === 1) {
      g.font = 'bold 62px Fredoka, sans-serif';
      g.fillText('1', 64, 52);
      g.font = 'bold 26px Fredoka, sans-serif';
      g.fillText('INICIO', 64, 102);
    } else if (this.layout.ladders[n] != null || this.ladderFrom[n] != null) {
      // escalera: cinta verde en el INICIO (a dónde sube) y naranja en el DESTINO (de dónde viene)
      g.font = `bold ${n >= 100 ? 42 : 52}px Fredoka, sans-serif`;
      g.fillText(String(n), 64, 50);
      this.drawLadderRibbon(g, n);
    } else {
      g.font = `bold ${n >= 100 ? 50 : 64}px Fredoka, sans-serif`;
      g.fillText(String(n), 64, 66);
    }
    if (n < this.total) this.drawDirection(g, n);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  /** Cinta en la parte baja de la casilla: 🪜 SUBE A x (inicio) o 🪜 LLEGA DE x (destino). */
  drawLadderRibbon(g, n) {
    const start = this.layout.ladders[n] != null;
    const text = start ? `▲ SUBE A ${this.layout.ladders[n]}` : `★ LLEGA DE ${this.ladderFrom[n]}`;
    g.save();
    g.fillStyle = start ? '#1f9d55' : '#e8730c';
    g.fillRect(4, 80, 120, 34);
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.lineWidth = 2;
    g.strokeRect(5, 81, 118, 32);
    g.fillStyle = '#ffffff';
    let fs = 21;
    do { g.font = `bold ${fs}px Fredoka, sans-serif`; } while (g.measureText(text).width > 112 && --fs > 11);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 64, 98);
    g.restore();
  }

  /** Letrero flotante (sprite) con texto, para marcar el inicio y el destino de una escalera. */
  makeLabel(title, big, color) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 6;
    g.beginPath();
    g.roundRect ? g.roundRect(6, 6, 244, 104, 26) : g.rect(6, 6, 244, 104);
    g.fill();
    g.stroke();
    g.beginPath(); g.moveTo(112, 108); g.lineTo(128, 126); g.lineTo(144, 108); g.closePath(); g.fill();   // piquito hacia la casilla
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 30px Fredoka, sans-serif';
    g.fillText(title, 128, 38);
    g.font = 'bold 40px Fredoka, sans-serif';
    g.fillText(big, 128, 80);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    s.scale.set(1.1, 0.55, 1);
    s.renderOrder = 5;
    return s;
  }

  /**
   * Flechita en la orilla de la casilla que apunta hacia la siguiente (para no perderse en el tablero).
   * En las vueltas (donde cambia la dirección) la flecha es más grande y brillante.
   */
  drawDirection(g, n) {
    const xy = this.grid.xy;
    const [x, y] = xy[n], [x2, y2] = xy[n + 1];
    const a = Math.atan2(-(y2 - y), x2 - x);   // en el lienzo, "arriba" es hacia el fondo del tablero
    let turn = false;
    if (n > 1) {
      const [x0, y0] = xy[n - 1];
      turn = Math.abs(Math.atan2(-(y - y0), x - x0) - a) > 0.01;
    }
    const r = 49, s = turn ? 14 : 11;
    g.save();
    g.translate(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
    g.rotate(a);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const chevron = () => { g.beginPath(); g.moveTo(-s * 0.7, -s); g.lineTo(s * 0.5, 0); g.lineTo(-s * 0.7, s); g.stroke(); };
    g.strokeStyle = 'rgba(30, 25, 50, 0.55)';
    g.lineWidth = turn ? 12 : 10;
    chevron();
    g.strokeStyle = turn ? '#ffd23f' : 'rgba(255,255,255,0.95)';
    g.lineWidth = turn ? 7 : 6;
    chevron();
    g.restore();
  }

  buildTiles() {
    const geo = new THREE.BoxGeometry(CELL * 0.96, 0.12, CELL * 0.96);
    const sideMat = new THREE.MeshStandardMaterial({ color: 0xf4ead5, roughness: 0.8 });
    for (let n = 1; n <= this.total; n++) {
      const { band, col, row } = this.cellToRowCol(n);
      const top = new THREE.MeshStandardMaterial({
        map: this.makeTileTexture(n, band, col, row),
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveIntensity: 0,
      });
      const mesh = new THREE.Mesh(geo, [sideMat, sideMat, top, sideMat, sideMat, sideMat]);
      const p = this.tilePosition(n);
      mesh.position.set(p.x, 0.06, p.z);
      mesh.receiveShadow = true;
      mesh.userData.n = n;
      this.group.add(mesh);
      this.tiles.push(mesh);
      this.tileMats[n] = top;
    }
  }

  buildStartPad() {
    const p = this.tilePosition(0);
    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(1.26, 1.36, 0.56, 48),
      new THREE.MeshStandardMaterial({ color: 0xfff1d6, roughness: 0.5 })
    );
    pad.position.set(p.x, -0.22, p.z);
    pad.receiveShadow = true;
    pad.castShadow = true;
    this.group.add(pad);

    const c = document.createElement('canvas');
    c.width = 256; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.font = 'bold 40px Fredoka, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('SALIDA', 128, 34);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.4, 0.35),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true })
    );
    label.rotation.x = -Math.PI / 2;
    label.position.set(p.x, -0.49, p.z + 1.7);
    this.group.add(label);
  }

  /* ---------------- Escaleras ---------------- */
  buildLadder(from, to) {
    const S = this.tilePosition(from), E = this.tilePosition(to);
    const dir = new THREE.Vector3().subVectors(E, S);
    const len = Math.hypot(dir.x, dir.z);
    const perp = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const h = Math.min(1.5, 0.2 + len * 0.1);
    const baseY = TILE_TOP + 0.08;

    const pointAt = t => new THREE.Vector3(S.x + dir.x * t, baseY + Math.sin(Math.PI * t) * h, S.z + dir.z * t);
    const centerPts = [], leftPts = [], rightPts = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const c = pointAt(i / steps);
      centerPts.push(c);
      leftPts.push(c.clone().addScaledVector(perp, 0.22));
      rightPts.push(c.clone().addScaledVector(perp, -0.22));
    }
    const center = new THREE.CatmullRomCurve3(centerPts);
    const left = new THREE.CatmullRomCurve3(leftPts);
    const right = new THREE.CatmullRomCurve3(rightPts);

    const group = new THREE.Group();
    const railMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.55 });
    const rungMat = new THREE.MeshStandardMaterial({ color: 0xdda15e, roughness: 0.5 });

    [left, right].forEach(curve => {
      const rail = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, 0.05, 10, false), railMat);
      rail.castShadow = true;
      group.add(rail);
      [0, 1].forEach(t => {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), railMat);
        cap.position.copy(curve.getPoint(t));
        group.add(cap);
      });
    });

    const rungs = Math.max(2, Math.round(len / 0.38));
    const up = new THREE.Vector3(0, 1, 0);
    for (let k = 0; k < rungs; k++) {
      const t = (k + 0.5) / rungs;
      const a = left.getPoint(t), b = right.getPoint(t);
      const d = new THREE.Vector3().subVectors(b, a);
      const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, d.length(), 8), rungMat);
      rung.position.copy(a).add(b).multiplyScalar(0.5);
      rung.quaternion.setFromUnitVectors(up, d.normalize());
      rung.castShadow = true;
      group.add(rung);
    }
    // letreros de INICIO y DESTINO: aparecen junto con la escalera (al usarla o al pasar el mouse)
    const startLabel = this.makeLabel('🪜 INICIO', `sube a ${to}`, '#1f9d55');
    startLabel.position.set(S.x, baseY + 0.95, S.z);
    const endLabel = this.makeLabel('🏁 DESTINO', `viene de ${from}`, '#e8730c');
    endLabel.position.set(E.x, baseY + 0.95, E.z);
    group.add(startLabel, endLabel);
    this.group.add(group);

    // puntas de la escalera (siempre visibles): un pedacito abajo y otro arriba
    const ends = new THREE.Group();
    const endRail = railMat.clone(), endRung = rungMat.clone();   // materiales propios: el cuerpo se desvanece
    const sub = (curve, a, b) => new THREE.CatmullRomCurve3([0, 1, 2, 3].map(k => curve.getPoint(a + (b - a) * k / 3)));
    const endLen = Math.min(0.2, 0.55 / Math.max(len, 0.1));
    [[0, endLen], [1 - endLen, 1]].forEach(([a, b]) => {
      const l = sub(left, a, b), r = sub(right, a, b);
      [l, r].forEach(c => {
        const rail = new THREE.Mesh(new THREE.TubeGeometry(c, 6, 0.05, 8, false), endRail);
        rail.castShadow = true;
        ends.add(rail);
      });
      const pa = left.getPoint((a + b) / 2), pb = right.getPoint((a + b) / 2);
      const d = new THREE.Vector3().subVectors(pb, pa);
      const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, d.length(), 8), endRung);
      rung.position.copy(pa).add(pb).multiplyScalar(0.5);
      rung.quaternion.setFromUnitVectors(up, d.normalize());
      ends.add(rung);
    });
    this.group.add(ends);

    this.ladders[from] = { to, curve: center, length: center.getLength(), group };
    this.makeGhost(group);
  }

  /* ---------------- Serpientes ---------------- */
  makeSnakeTexture([base, belly]) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#' + base.toString(16).padStart(6, '0');
    g.fillRect(0, 0, 128, 64);
    g.fillStyle = '#' + belly.toString(16).padStart(6, '0');
    for (let i = 0; i < 2; i++) {
      const cx = 32 + i * 64;
      g.beginPath();
      g.moveTo(cx, 6); g.lineTo(cx + 22, 32); g.lineTo(cx, 58); g.lineTo(cx - 22, 32);
      g.closePath(); g.fill();
    }
    g.fillStyle = 'rgba(0,0,0,0.25)';
    for (let i = 0; i < 2; i++) {
      g.beginPath(); g.arc(32 + i * 64, 32, 6, 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  buildSnake(head, tail, idx) {
    const S = this.tilePosition(head), E = this.tilePosition(tail);
    const dir = new THREE.Vector3().subVectors(E, S);
    const len = Math.hypot(dir.x, dir.z);
    const perp = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const waves = Math.max(1, Math.round(len / 2.6));
    const amp = Math.min(0.5, 0.18 + len * 0.045);
    const y = TILE_TOP + 0.13;

    const pts = [];
    const N = Math.max(8, Math.round(len * 4));
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const env = Math.pow(Math.sin(Math.PI * t), 0.6);
      const off = Math.sin(t * Math.PI * 2 * waves) * amp * env;
      pts.push(new THREE.Vector3(S.x + dir.x * t, y, S.z + dir.z * t).addScaledVector(perp, off));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const colors = SNAKE_COLORS[idx % SNAKE_COLORS.length];

    const tubular = Math.max(60, Math.round(len * 30));
    const radial = 14;
    const geo = new THREE.TubeGeometry(curve, tubular, 0.15, radial, false);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i <= tubular; i++) {
      const u = i / tubular;
      const P = curve.getPointAt(u);
      const scale = u < 0.06 ? 0.7 + (u / 0.06) * 0.3 : 1 - 0.85 * Math.pow((u - 0.06) / 0.94, 1.4);
      for (let j = 0; j <= radial; j++) {
        const k = i * (radial + 1) + j;
        v.fromBufferAttribute(pos, k).sub(P).multiplyScalar(scale).add(P);
        pos.setXYZ(k, v.x, v.y, v.z);
      }
    }
    geo.computeVertexNormals();
    const tex = this.makeSnakeTexture(colors);
    tex.repeat.set(Math.max(2, Math.round(len * 2.2)), 1);
    const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.1 }));
    body.castShadow = true;

    const group = new THREE.Group();   // el cuerpo (sólo se ve cuando alguien baja por ella)
    group.add(body);

    // punta de la cola (siempre visible)
    const tailDir = curve.getTangentAt(1);
    tailDir.y = 0; tailDir.normalize();
    const tailTip = new THREE.Mesh(
      new THREE.ConeGeometry(0.075, 0.34, 12),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35 })
    );
    tailTip.position.copy(curve.getPointAt(1)).addScaledVector(tailDir, -0.06);
    tailTip.position.y = y - 0.02;
    tailTip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tailDir);
    tailTip.rotateX(-0.25);
    tailTip.castShadow = true;
    this.group.add(tailTip);

    const tangent = curve.getTangentAt(0).negate();
    tangent.y = 0; tangent.normalize();
    const headGroup = new THREE.Group();
    headGroup.position.copy(S).addScaledVector(tangent, 0.12);
    headGroup.position.y = y + 0.03;
    headGroup.lookAt(headGroup.position.clone().add(tangent));

    const skull = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 24, 16),
      new THREE.MeshStandardMaterial({ color: colors[0], roughness: 0.35 })
    );
    skull.scale.set(1, 0.62, 1.35);
    skull.castShadow = true;
    headGroup.add(skull);

    const eyeWhite = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 });
    const pupil = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.1 });
    [-1, 1].forEach(s => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 10), eyeWhite);
      eye.position.set(s * 0.1, 0.09, 0.1);
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), pupil);
      p.position.set(s * 0.012, 0.02, 0.04);
      eye.add(p);
      headGroup.add(eye);
    });

    const tongue = new THREE.Group();
    const tongueMat = new THREE.MeshStandardMaterial({ color: 0xff3355, roughness: 0.4 });
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.012, 0.16), tongueMat);
    stem.position.z = 0.08;
    tongue.add(stem);
    [-1, 1].forEach(s => {
      const fork = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 0.07), tongueMat);
      fork.position.set(s * 0.018, 0, 0.18);
      fork.rotation.y = s * 0.45;
      tongue.add(fork);
    });
    tongue.position.set(0, -0.03, 0.22);
    headGroup.add(tongue);
    this.tongues.push({ mesh: tongue, phase: Math.random() * 10 });

    this.group.add(headGroup);   // la cabeza siempre se ve
    this.group.add(group);
    this.snakes[head] = { to: tail, curve, length: curve.getLength(), group };
    this.makeGhost(group);
  }

  /* ---------------- Transparencia de escaleras y serpientes ---------------- */
  /** En reposo el cuerpo queda invisible (sólo se ven las puntas); aparece cuando alguien lo usa. */
  makeGhost(group) {
    const mats = new Set();
    const meshes = [];
    group.traverse(o => {
      if (!o.isMesh) return;
      meshes.push(o);
      mats.add(o.material);
    });
    group.userData.ghost = { mats: [...mats], meshes, active: 0 };
    this.setOpacity(group, IDLE_OPACITY);
  }

  setOpacity(group, opacity) {
    const { mats, meshes } = group.userData.ghost;
    group.visible = opacity > 0.001;   // invisible: ni se dibuja ni hace sombra
    const solid = opacity >= 0.999;
    for (const m of mats) {
      if (m.transparent !== !solid) m.needsUpdate = true;
      m.transparent = !solid;
      m.depthWrite = solid;
      m.opacity = opacity;
    }
    for (const o of meshes) o.castShadow = solid;
  }

  /**
   * Con el mouse encima de la casilla de una escalera o serpiente se asoma su cuerpo (n = null lo esconde).
   */
  peek(n) {
    if (this.peeking === n) return;
    const groupOf = c => (this.ladders[c] || this.snakes[c] || this.ladders[this.ladderFrom[c]])?.group;
    const prev = groupOf(this.peeking);
    if (prev && !prev.userData.ghost.active) this.setOpacity(prev, IDLE_OPACITY);
    this.peeking = n;
    const g = groupOf(n);
    if (g && !g.userData.ghost.active) this.setOpacity(g, 0.55);
  }

  /** Muestra la escalera/serpiente (on=true) o la vuelve a esconder. */
  highlight(kind, from, on) {
    const item = (kind === 'ladder' ? this.ladders : this.snakes)[from];
    const g = item?.group?.userData.ghost;
    if (!g) return Promise.resolve();
    g.active += on ? 1 : -1;
    if (!on && g.active > 0) return Promise.resolve();   // otra ficha la sigue usando
    const group = item.group;
    const startO = item.group.visible ? g.mats[0].opacity : 0;
    const endO = on ? 1 : (this.peeking === from ? 0.55 : IDLE_OPACITY);
    return tween(0.25, t => this.setOpacity(group, startO + (endO - startO) * t));
  }

  /* ---------------- Tuberías: tubos de cristal de fábrica de dulces ---------------- */
  /** Texturas y materiales compartidos por todos los tubos (se crean una sola vez). */
  pipeAssets() {
    if (this.pipeKit) return this.pipeKit;
    const canvasTex = (w, h, draw) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    // reflejo falso para el vidrio y el oro: cielo oscuro con una franja de luz y unos destellos
    const env = canvasTex(256, 128, (x, w, h) => {
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#1b1630'); g.addColorStop(0.42, '#6a6fa8'); g.addColorStop(0.5, '#ffffff');
      g.addColorStop(0.58, '#8a7fb8'); g.addColorStop(1, '#241a2c');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      x.fillStyle = 'rgba(255,255,255,0.9)';
      [[40, 30, 14], [150, 22, 10], [210, 40, 8]].forEach(([cx, cy, r]) => { x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill(); });
    });
    env.mapping = THREE.EquirectangularReflectionMapping;

    // remolino del líquido (franjas diagonales de caramelo; se desplaza en update)
    const swirl = (a, b) => {
      const t = canvasTex(64, 128, (x, w, h) => {
        x.fillStyle = a; x.fillRect(0, 0, w, h);
        x.fillStyle = b;
        for (let i = -2; i < 6; i++) {
          x.beginPath();
          x.moveTo(0, i * 32); x.lineTo(w, i * 32 + 32); x.lineTo(w, i * 32 + 46); x.lineTo(0, i * 32 + 14);
          x.fill();
        }
      });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(2, 1);
      return t;
    };
    // remolino brillante de la boca del tubo
    const portal = canvasTex(128, 128, (x, w) => {
      const c = w / 2;
      const g = x.createRadialGradient(c, c, 0, c, c, c);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(0, 0, w, w);
      x.strokeStyle = 'rgba(255,255,255,0.9)'; x.lineWidth = 4; x.lineCap = 'round';
      for (let arm = 0; arm < 3; arm++) {
        x.beginPath();
        for (let k = 0; k <= 40; k++) {
          const t = k / 40, ang = arm * (Math.PI * 2 / 3) + t * Math.PI * 2.2, r = 6 + t * (c - 10);
          const px = c + Math.cos(ang) * r, py = c + Math.sin(ang) * r;
          k ? x.lineTo(px, py) : x.moveTo(px, py);
        }
        x.stroke();
      }
    });

    // sabores: [fondo del líquido, franja, brillo]
    const FLAVORS = [
      ['#ff4f9a', '#ffd1e6', 0xff3d8f],   // fresa
      ['#21d4c4', '#c8fff8', 0x14c8b8],   // menta
      ['#9b5cff', '#e6d6ff', 0x8a47ff],   // uva
      ['#ffa526', '#fff0c2', 0xff9a10],   // caramelo
    ];
    const H = PIPE_H;
    this.pipeKit = {
      H,
      geo: {
        glass: new THREE.CylinderGeometry(0.3, 0.3, H - 0.06, 40, 1, true),
        cap: new THREE.CircleGeometry(0.3, 40),
        liquid: new THREE.CylinderGeometry(0.25, 0.25, H * 0.72, 28, 1, true),
        ring: new THREE.TorusGeometry(0.31, 0.03, 12, 40),
        base: new THREE.CylinderGeometry(0.36, 0.42, 0.08, 40),
        gem: new THREE.OctahedronGeometry(0.06),
        bubble: new THREE.SphereGeometry(0.035, 10, 8),
        portal: new THREE.CircleGeometry(0.28, 40),
      },
      mat: {
        glass: new THREE.MeshPhysicalMaterial({
          color: 0xeaf6ff, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.22,
          clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.9, iridescenceIOR: 1.6,
          envMap: env, envMapIntensity: 1.6, side: THREE.DoubleSide, depthWrite: false,
        }),
        gold: new THREE.MeshStandardMaterial({ color: 0xf2c35b, metalness: 1, roughness: 0.22, envMap: env, envMapIntensity: 1.4 }),
        bubble: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.5, transparent: true, opacity: 0.7, roughness: 0.1 }),
        flavors: FLAVORS.map(([a, b, glow]) => ({
          liquid: new THREE.MeshStandardMaterial({
            map: swirl(a, b), emissive: glow, emissiveIntensity: 0.55, transparent: true, opacity: 0.92,
            roughness: 0.3, side: THREE.DoubleSide, depthWrite: false,
          }),
          portal: new THREE.MeshBasicMaterial({ map: portal, color: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
          gem: new THREE.MeshPhysicalMaterial({ color: glow, emissive: glow, emissiveIntensity: 0.4, roughness: 0.05, metalness: 0.1, clearcoat: 1, envMap: env }),
        })),
      },
    };
    return this.pipeKit;
  }

  buildPipe(n) {
    const { H, geo: G, mat: M } = this.pipeAssets();
    const flavor = M.flavors[Object.keys(this.pipes).length % M.flavors.length];
    const g = new THREE.Group();
    g.position.copy(this.tilePosition(n));

    // pie dorado
    const base = new THREE.Mesh(G.base, M.gold);
    base.position.y = 0.035;
    base.castShadow = base.receiveShadow = true;
    // líquido de caramelo girando por dentro
    const liquid = new THREE.Mesh(G.liquid, flavor.liquid);
    liquid.position.y = 0.07 + H * 0.36;
    liquid.renderOrder = 1;
    // tubo de vidrio
    const glass = new THREE.Mesh(G.glass, M.glass);
    glass.position.y = (H - 0.06) / 2 + 0.03;
    glass.renderOrder = 3;
    glass.castShadow = true;
    // anillo dorado en la boca
    const rings = [H - 0.02].map(y => {
      const r = new THREE.Mesh(G.ring, M.gold);
      r.rotation.x = Math.PI / 2;
      r.position.y = y;
      r.castShadow = true;
      return r;
    });
    // gemas alrededor de la boca
    const gems = [0, 1, 2, 3].map(i => {
      const a = i * Math.PI / 2 + Math.PI / 4;
      const m = new THREE.Mesh(G.gem, flavor.gem);
      m.position.set(Math.cos(a) * 0.33, H - 0.02, Math.sin(a) * 0.33);
      m.scale.y = 1.5;
      return m;
    });
    // tapa de vidrio casi invisible (aquí se para la ficha) y el remolino que brilla
    const cap = new THREE.Mesh(G.cap, M.glass);
    cap.rotation.x = -Math.PI / 2;
    cap.position.y = H;
    cap.renderOrder = 3;
    const portal = new THREE.Mesh(G.portal, flavor.portal);
    portal.rotation.x = -Math.PI / 2;
    portal.position.y = H + 0.004;
    portal.renderOrder = 4;
    // burbujas que suben
    const bubbles = [0, 1, 2, 3, 4].map(i => {
      const b = new THREE.Mesh(G.bubble, M.bubble);
      b.userData = { phase: i / 5 + Math.random() * 0.1, ang: Math.random() * Math.PI * 2, r: 0.06 + Math.random() * 0.12, size: 0.6 + Math.random() * 0.7 };
      b.renderOrder = 2;
      return b;
    });

    g.add(base, liquid, glass, ...rings, ...gems, cap, portal, ...bubbles);
    this.group.add(g);
    this.pipes[n] = { group: g, portal, bubbles, gems, liquid, phase: Math.random() * 10 };
  }

  /* ---------------- Casillas misteriosas ❓ ---------------- */
  buildMystery(n) {
    if (!this.qTex) {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      const glow = g.createRadialGradient(64, 64, 8, 64, 64, 62);
      glow.addColorStop(0, 'rgba(210,160,255,0.95)');
      glow.addColorStop(0.55, 'rgba(150,80,255,0.55)');
      glow.addColorStop(1, 'rgba(120,60,255,0)');
      g.fillStyle = glow;
      g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ffffff';
      g.font = 'bold 86px Fredoka, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.shadowColor = 'rgba(60,0,140,0.9)';
      g.shadowBlur = 10;
      g.fillText('?', 64, 70);
      this.qTex = new THREE.CanvasTexture(c);
      this.qTex.colorSpace = THREE.SRGBColorSpace;
    }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.qTex, transparent: true, depthWrite: false }));
    const p = this.tilePosition(n);
    sprite.scale.set(0.6, 0.6, 1);
    sprite.position.set(p.x, 1.05, p.z);
    this.group.add(sprite);
    this.mysterySprites.push({ sprite, phase: n });
  }

  /* ---------------- Ranita 🐸 ---------------- */
  buildFrog(n, robot = false) {
    if (robot && !this.robotMat) {
      this.robotMat = {
        skin: new THREE.MeshStandardMaterial({ color: 0x9aa6b8, roughness: 0.25, metalness: 0.85 }),
        belly: new THREE.MeshStandardMaterial({ color: 0x5c6878, roughness: 0.3, metalness: 0.8 }),
        eye: new THREE.MeshStandardMaterial({ color: 0xff3b3b, emissive: 0xff2020, emissiveIntensity: 1.2, roughness: 0.2 }),
        pupil: new THREE.MeshStandardMaterial({ color: 0x220000, roughness: 0.2 }),
        mouth: new THREE.MeshStandardMaterial({ color: 0x2b313b, roughness: 0.4, metalness: 0.6 }),
        light: new THREE.MeshStandardMaterial({ color: 0x5dffb0, emissive: 0x2dff90, emissiveIntensity: 1.5 }),
      };
    }
    if (!this.frogMat) {
      this.frogMat = {
        skin: new THREE.MeshStandardMaterial({ color: 0x46c44f, roughness: 0.45 }),
        belly: new THREE.MeshStandardMaterial({ color: 0xc9f27a, roughness: 0.6 }),
        eye: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 }),
        pupil: new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.1 }),
        mouth: new THREE.MeshStandardMaterial({ color: 0x1f5a24, roughness: 0.6 }),
      };
    }
    const M = robot ? this.robotMat : this.frogMat;
    const frog = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), M.skin);
    body.scale.set(1.1, 0.75, 1);
    body.position.y = 0.11;
    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), M.belly);
    belly.scale.set(1, 0.6, 0.6);
    belly.position.set(0, 0.08, 0.08);
    frog.add(body, belly);
    [-1, 1].forEach(s => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), M.skin);
      eye.position.set(s * 0.08, 0.22, 0.06);
      const white = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10), M.eye);
      white.position.set(0, 0.01, 0.025);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), M.pupil);
      pupil.position.set(0, 0.012, 0.05);
      eye.add(white, pupil);
      const leg = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), M.skin);
      leg.scale.set(0.7, 0.55, 1.3);
      leg.position.set(s * 0.15, 0.05, -0.03);
      frog.add(eye, leg);
    });
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.008, 6, 16, Math.PI), M.mouth);
    mouth.rotation.set(0, 0, Math.PI);
    mouth.position.set(0, 0.13, 0.145);
    frog.add(mouth);
    let light = null;
    if (robot) {
      // antena con foquito y remaches
      const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.16, 6), M.belly);
      antenna.position.set(0, 0.3, -0.02);
      light = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), M.light);
      light.position.set(0, 0.39, -0.02);
      frog.add(antenna, light);
      [-1, 1].forEach(s => {
        const bolt = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), M.belly);
        bolt.position.set(s * 0.12, 0.13, 0.1);
        frog.add(bolt);
      });
    }
    frog.traverse(o => { if (o.isMesh) o.castShadow = true; });

    // en una esquina de la casilla, mirando al centro, para no tapar las fichas
    const p = this.tilePosition(n);
    frog.position.set(p.x + 0.3, TILE_TOP, p.z - 0.3);
    frog.rotation.y = -Math.PI / 4;
    frog.scale.setScalar(0.9);
    this.group.add(frog);
    this.frogs[n] = { group: frog, hop: 0, phase: n * 1.7, robot, light };
  }

  /* ---------------- Cuchara-catapulta 🥄 ---------------- */
  buildSpoon(n) {
    if (!this.spoonMat) {
      this.spoonMat = {
        metal: new THREE.MeshStandardMaterial({ color: 0xdfe3ea, roughness: 0.22, metalness: 0.9, side: THREE.DoubleSide }),
        wood: new THREE.MeshStandardMaterial({ color: 0x9c6b3c, roughness: 0.7 }),
      };
    }
    const M = this.spoonMat;
    const p = this.tilePosition(n);
    const group = new THREE.Group();          // gira (yaw) para apuntar al destino
    group.position.set(p.x, TILE_TOP, p.z);

    // base de madera (el fulcro)
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.22, 0.14), M.wood);
    base.position.set(0, 0.11, -0.3);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.3, 10), M.wood);
    post.rotation.z = Math.PI / 2;
    post.position.set(0, SPOON_PIVOT_Y, -0.3);

    // brazo = cuchara; gira alrededor del eje X en el fulcro. El cucharón va hacia +z.
    const arm = new THREE.Group();
    arm.position.set(0, SPOON_PIVOT_Y, -0.3);
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.04, 0.44, 12), M.metal);
    handle.rotation.x = Math.PI / 2;
    handle.position.z = 0.2;
    const bowl = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), M.metal);
    bowl.scale.set(1, 0.55, 1.3);
    bowl.position.z = 0.55;
    arm.add(handle, bowl);
    arm.rotation.x = SPOON_REST;
    [base, post, handle, bowl].forEach(m => { m.castShadow = true; });
    group.add(base, post, arm);

    // en reposo el cucharón mira hacia la cámara (+z) y lanzaría hacia la meta (-z)
    group.rotation.y = 0;
    this.group.add(group);
    this.spoons[n] = { group, arm, bowl };
  }

  /** Punto (en el mundo) dentro del cucharón donde va la ficha. */
  spoonBowlPosition(n) {
    const s = this.spoons[n];
    s.group.updateMatrixWorld(true);
    return s.bowl.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.04, 0));
  }

  /** Gira la cuchara para que el lanzamiento (hacia atrás del cucharón) vaya hacia `target`. */
  spoonAim(n, target) {
    const s = this.spoons[n];
    const d = new THREE.Vector3().subVectors(target, s.group.position);
    const goal = Math.atan2(-d.x, -d.z);
    const from = s.group.rotation.y;
    let delta = ((goal - from) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
    // además crece para que se note bien la catapulta
    return tween(0.5, e => {
      s.group.rotation.y = from + delta * e;
      s.group.scale.setScalar(1 + (SPOON_BIG - 1) * e);
    }, ease.inOutCubic);
  }

  /** Carga: el cucharón baja un poco (tensión). onFrame se llama en cada cuadro. */
  spoonWindUp(n, onFrame) {
    const s = this.spoons[n];
    return tween(0.55, e => {
      s.arm.rotation.x = SPOON_REST + (SPOON_LOADED - SPOON_REST) * e;
      onFrame?.();
    }, ease.inOutSine);
  }

  /** ¡Lanza! El brazo da el golpe hacia arriba y atrás; onFrame(t) se llama en cada cuadro. */
  spoonFire(n, onFrame) {
    const s = this.spoons[n];
    return tween(0.28, (e, t) => {
      s.arm.rotation.x = SPOON_LOADED + (SPOON_FIRED - SPOON_LOADED) * e;
      onFrame?.(t);
    }, t => t * t);
  }

  /** La cuchara vuelve sola a su posición de reposo, con un rebotito. */
  spoonReset(n) {
    const s = this.spoons[n];
    const from = s.arm.rotation.x;
    return tween(0.9, (e, t) => {
      s.arm.rotation.x = from + (SPOON_REST - from) * e + Math.sin(t * Math.PI * 3) * 0.12 * (1 - t);
      s.group.scale.setScalar(SPOON_BIG + (1 - SPOON_BIG) * e);
    }, ease.outCubic);
  }

  /* ---------------- Cañón 💣 ---------------- */
  buildCannon(n) {
    if (!this.cannonMat) {
      this.cannonMat = {
        iron: new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.35, metalness: 0.85 }),
        wood: new THREE.MeshStandardMaterial({ color: 0x7a4a26, roughness: 0.7 }),
        brass: new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.3, metalness: 0.9 }),
      };
    }
    const M = this.cannonMat;
    const p = this.tilePosition(n);
    const group = new THREE.Group();          // gira (yaw) para apuntar
    group.position.set(p.x - 0.22, TILE_TOP, p.z - 0.22);

    const carriage = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.3), M.wood);
    carriage.position.y = 0.11;
    group.add(carriage);
    [-1, 1].forEach(s => {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.035, 16), M.wood);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(s * 0.12, 0.1, 0.02);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.045, 10), M.brass);
      hub.rotation.z = Math.PI / 2;
      hub.position.copy(wheel.position);
      group.add(wheel, hub);
    });

    // el cañón apunta hacia +z y se inclina hacia arriba
    const barrel = new THREE.Group();
    barrel.position.set(0, 0.18, -0.04);
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.42, 16), M.iron);
    tube.rotation.x = Math.PI / 2;
    tube.position.z = 0.12;
    const muzzle = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.018, 8, 18), M.brass);
    muzzle.position.z = 0.33;
    const back = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 10), M.iron);
    back.position.z = -0.09;
    barrel.add(tube, muzzle, back);
    barrel.rotation.x = -0.6;
    group.add(barrel);
    group.traverse(o => { if (o.isMesh) o.castShadow = true; });
    group.rotation.y = Math.PI;               // en reposo mira hacia la meta
    this.group.add(group);
    this.cannons[n] = { group, barrel, muzzle };
  }

  /* ---------------- Cohete 🚀 ---------------- */
  /** Modelo de cohete (también lo usa la animación del lanzamiento). */
  static makeRocket() {
    const white = new THREE.MeshStandardMaterial({ color: 0xf4f4f8, roughness: 0.35, metalness: 0.2 });
    const red = new THREE.MeshStandardMaterial({ color: 0xe5484d, roughness: 0.4 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x6ad7ff, roughness: 0.1, metalness: 0.4, emissive: 0x1a5a7a });
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.42, 18), white);
    body.position.y = 0.27;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.2, 18), red);
    nose.position.y = 0.58;
    const window_ = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 8), glass);
    window_.position.set(0, 0.34, 0.085);
    g.add(body, nose, window_);
    for (let k = 0; k < 3; k++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.14, 0.1), red);
      const a = (k / 3) * Math.PI * 2;
      fin.position.set(Math.sin(a) * 0.1, 0.12, Math.cos(a) * 0.1);
      fin.rotation.y = a;
      g.add(fin);
    }
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    return g;
  }

  buildRocket(n) {
    const p = this.tilePosition(n);
    const group = Board.makeRocket();
    group.position.set(p.x + 0.24, TILE_TOP, p.z - 0.24);
    group.scale.setScalar(0.85);
    this.group.add(group);
    this.rockets[n] = group;
  }

  /** "¡Ven aquí!": un gancho clavado en la casilla con su cadena enrollada. */
  buildHook(n) {
    const p = this.tilePosition(n);
    const steel = new THREE.MeshStandardMaterial({ color: 0xc3c8d2, metalness: 0.85, roughness: 0.3 });
    const g = new THREE.Group();
    const blade = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.3, 4), steel);
    blade.rotation.x = Math.PI;   // clavado con la punta hacia abajo
    blade.position.y = 0.12;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.018, 6, 14), steel);
    ring.position.y = 0.33;
    g.add(blade, ring);
    for (let k = 0; k < 3; k++) {   // eslabones tirados alrededor
      const link = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.018, 6, 12), steel);
      const a = k * 2.1;
      link.position.set(Math.cos(a) * 0.17, 0.02, Math.sin(a) * 0.17);
      link.rotation.set(Math.PI / 2, 0, a);
      g.add(link);
    }
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.position.set(p.x + 0.24, TILE_TOP, p.z - 0.24);
    this.group.add(g);
  }

  /** Casa bolera 🎳: una bola de boliche y tres bolos sobre la casilla. */
  buildBowl(n) {
    const p = this.tilePosition(n);
    if (!this.bowlMats) {
      this.bowlMats = {
        ball: new THREE.MeshStandardMaterial({ color: 0x2742a8, metalness: 0.25, roughness: 0.18 }),
        hole: new THREE.MeshStandardMaterial({ color: 0x0b0e1a, roughness: 0.9 }),
        pin: new THREE.MeshStandardMaterial({ color: 0xf6f3ea, roughness: 0.35 }),
        band: new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.4 }),
      };
      // bolo: perfil torneado
      const pts = [[0, 0], [0.035, 0], [0.05, 0.05], [0.045, 0.1], [0.025, 0.15], [0.022, 0.18], [0.032, 0.22], [0.028, 0.25], [0, 0.27]]
        .map(([x, y]) => new THREE.Vector2(x, y));
      this.pinGeo = new THREE.LatheGeometry(pts, 14);
      this.ballGeo = new THREE.SphereGeometry(0.15, 22, 16);
      this.holeGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.05, 8);
      this.bandGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.02, 12);
    }
    const M = this.bowlMats;
    const g = new THREE.Group();
    const ball = new THREE.Mesh(this.ballGeo, M.ball);
    ball.position.set(-0.14, 0.15, 0.1);
    [[0, 0.07, 0.13], [-0.045, 0.12, 0.08], [0.045, 0.12, 0.08]].forEach(([x, y, z]) => {   // los tres hoyos
      const h = new THREE.Mesh(this.holeGeo, M.hole);
      h.position.set(x, y, z);
      h.lookAt(0, 0, 0);
      h.rotateX(Math.PI / 2);
      ball.add(h);
    });
    g.add(ball);
    [[0.12, -0.16], [0.2, -0.06], [0.04, -0.06]].forEach(([x, z]) => {
      const pin = new THREE.Mesh(this.pinGeo, M.pin);
      pin.position.set(x, 0, z);
      const band = new THREE.Mesh(this.bandGeo, M.band);
      band.position.y = 0.2;
      pin.add(band);
      g.add(pin);
    });
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.position.set(p.x, TILE_TOP, p.z);
    this.group.add(g);
  }

  /** El cohete de la casilla n despega (se esconde) o vuelve a aparecer. */
  rocketVisible(n, v) { if (this.rockets[n]) this.rockets[n].visible = v; }
  rocketBase(n) { return this.rockets[n]?.position.clone() ?? this.tilePosition(n); }

  /** Punto del mundo de una posición de la cuadrícula (x = columna, y = fila; acepta .5). */
  gridPoint(x, y) {
    return new THREE.Vector3((x - this.halfX) * CELL, TILE_TOP, (this.halfZ - y) * CELL);
  }

  /** Punto (en el mundo) de la boca del cañón. */
  cannonMuzzle(n) {
    const c = this.cannons[n];
    if (!c) return this.cellPosition(n).add(new THREE.Vector3(0, 0.55, 0));   // disparo desde otra casilla (❓)
    c.group.updateMatrixWorld(true);
    return c.muzzle.getWorldPosition(new THREE.Vector3());
  }

  /** Gira el cañón hacia `target` (y lo agranda un poco para que se note). */
  cannonAim(n, target) {
    const c = this.cannons[n];
    if (!c) return Promise.resolve();
    const d = new THREE.Vector3().subVectors(target, c.group.position);
    const goal = Math.atan2(d.x, d.z);
    const from = c.group.rotation.y;
    const delta = ((goal - from) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
    return tween(0.55, e => {
      c.group.rotation.y = from + delta * e;
      c.group.scale.setScalar(1 + 0.5 * e);
    }, ease.inOutCubic);
  }

  /** ¡Pum! El cañón retrocede y vuelve. */
  cannonRecoil(n) {
    const c = this.cannons[n];
    if (!c) return Promise.resolve();
    return tween(0.5, (e, t) => {
      c.barrel.position.z = -0.04 - Math.sin(Math.min(1, t * 3) * Math.PI) * 0.12 * (1 - t);
    });
  }

  cannonReset(n) {
    const c = this.cannons[n];
    if (!c) return Promise.resolve();
    const from = c.group.scale.x;
    return tween(0.5, e => { c.group.scale.setScalar(from + (1 - from) * e); }, ease.outCubic);
  }

  /* ---------------- Vista previa del brinco de la ranita robot ---------------- */
  /** Ilumina el camino (suave) y la casilla destino (fuerte). */
  showPreview(cells) {
    this.clearPreview();
    cells.forEach((n, i) => {
      const mat = this.tileMats[n];
      if (!mat) return;
      const last = i === cells.length - 1;
      mat.emissive.setHex(last ? 0x5dffb0 : 0x8fd3ff);
      mat.emissiveIntensity = last ? 0.75 : 0.3;
      this.previewCells.push(n);
    });
  }

  clearPreview() {
    this.previewCells.forEach(n => { const m = this.tileMats[n]; if (m) m.emissiveIntensity = 0; });
    this.previewCells = [];
  }

  /** Qué hay en una casilla (texto corto para la vista previa y el tooltip). */
  describeCell(n) {
    const L = this.layout;
    if (n === this.total) return '🏆 ¡la meta!';
    if (L.ladders[n] != null) return `🪜 inicio de escalera: sube a ${L.ladders[n]}`;
    if (this.ladderFrom[n] != null && L.snakes[n] == null && !this.pipeSet.has(n)) return `🏁 destino de la escalera que viene de ${this.ladderFrom[n]}`;
    if (L.snakes[n] != null) return `🐍 baja a ${L.snakes[n]}`;
    if (this.pipeSet.has(n)) return '🧪 tubo de cristal';
    if (this.robotSet.has(n)) return '🤖 ranita robot';
    if (this.frogSet.has(n)) return '🐸 ranita';
    if (this.spoonSet.has(n)) return '🥄 cuchara';
    if (this.cannonSet.has(n)) return '💣 cañón';
    if (this.rocketSet.has(n)) return '🚀 cohete';
    if (this.hookSet.has(n)) return '⛓️ ¡ven aquí!';
    if (this.bowlSet.has(n)) return '🎳 casa bolera';
    if (this.mysterySet?.has(n)) return '❓ misteriosa';
    return '';
  }

  /** La ranita de la casilla n da un brinco (cuando alguien cae ahí). */
  frogHop(n) {
    const f = this.frogs[n];
    if (!f) return Promise.resolve();
    return tween(0.45, t => { f.hop = Math.sin(t * Math.PI); });
  }

  /* ---------------- Efectos ---------------- */
  flashTile(n, color = 0xffffff) {
    const mat = this.tileMats[n];
    if (!mat) return;
    mat.emissive.setHex(color);
    return tween(0.7, t => { mat.emissiveIntensity = Math.sin(t * Math.PI) * 0.55; });
  }

  update(time) {
    for (const t of this.tongues) {
      const s = Math.sin(time * 3 + t.phase);
      t.mesh.scale.set(1, 1, s > 0.85 ? 1 : 0.0001);
    }
    // los "?" flotan
    for (const m of this.mysterySprites) {
      m.sprite.position.y = 1.05 + Math.sin(time * 2 + m.phase) * 0.08;
      const s = 0.6 + Math.sin(time * 3 + m.phase) * 0.04;
      m.sprite.scale.set(s, s, 1);
    }
    // las ranitas respiran y brincan
    for (const n in this.frogs) {
      const f = this.frogs[n];
      const breathe = 1 + Math.sin(time * 4 + f.phase) * 0.04;
      f.group.scale.set(0.9 * breathe, 0.9 / breathe, 0.9 * breathe);
      f.group.position.y = TILE_TOP + f.hop * 0.45;
      if (f.light) f.light.material.emissiveIntensity = 0.6 + Math.max(0, Math.sin(time * 6 + f.phase)) * 1.4;
    }
    // tubos de cristal: el remolino gira, las burbujas suben y las gemas destellan
    if (this.pipeKit) {
      for (const fl of this.pipeKit.mat.flavors) fl.liquid.map.offset.set(time * 0.08, -time * 0.35);
      const top = this.pipeKit.H * 0.78;
      for (const n in this.pipes) {
        const p = this.pipes[n];
        p.portal.rotation.z = -time * 1.6 + p.phase;
        const pulse = 1 + Math.sin(time * 3 + p.phase) * 0.06;
        p.portal.scale.set(pulse, pulse, 1);
        for (const b of p.bubbles) {
          const u = (time * 0.32 + b.userData.phase) % 1;
          const a = b.userData.ang + u * 3;
          b.position.set(Math.cos(a) * b.userData.r, 0.1 + u * top, Math.sin(a) * b.userData.r);
          b.scale.setScalar(b.userData.size * (0.5 + u * 0.7) * (u > 0.92 ? (1 - u) / 0.08 : 1));
        }
        p.gems.forEach((m, i) => { m.rotation.y = time * 1.2 + i; });
      }
    }
  }

  dispose() {
    this.scene.remove(this.group);
    const seen = new Set();
    this.group.traverse(o => {
      if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      mats.forEach(m => {
        if (seen.has(m)) return;
        seen.add(m);
        m.map?.dispose();
        m.dispose();
      });
    });
  }
}
