import * as THREE from 'three';
import { tween, ease } from './utils.js';

/* =========================================================
   Figuras: ficha clásica y piezas de ajedrez.
   Todas tienen la misma base (radio 0.24) para caber en casillas y tuberías.
   ========================================================= */
const lathe = pts => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 32);
const BASE = [[0, 0], [0.24, 0], [0.25, 0.035], [0.22, 0.07]];

const geoCache = new Map();
const cached = (key, make) => {
  if (!geoCache.has(key)) geoCache.set(key, make());
  return geoCache.get(key);
};

/** Silueta de cabeza de caballo (mirando a la derecha), se extruye para darle volumen. */
function horseHeadGeometry() {
  const s = new THREE.Shape();
  const pts = [
    [-0.13, 0.14], [0.13, 0.14], [0.1, 0.26], [0.19, 0.35], [0.22, 0.43], [0.16, 0.48],
    [0.06, 0.55], [0.03, 0.63], [-0.02, 0.58], [-0.06, 0.64], [-0.1, 0.55], [-0.15, 0.42], [-0.16, 0.28],
  ];
  s.moveTo(...pts[0]);
  pts.slice(1).forEach(p => s.lineTo(...p));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.13, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 2, curveSegments: 4,
  });
  g.translate(0, 0, -0.065);
  g.rotateY(-Math.PI / 2);   // que mire hacia la cámara (+z)
  return g;
}

/** Devuelve { meshes, height } para el tipo de ficha. */
function buildPiece(kind, mat) {
  const parts = [];
  const add = (geo, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parts.push(m);
    return m;
  };
  let height;
  switch (kind) {
    case 'rook': {
      add(cached('rook', () => lathe([...BASE, [0.16, 0.1], [0.13, 0.14], [0.12, 0.36], [0.15, 0.4], [0.17, 0.42], [0.17, 0.52], [0, 0.52]])));
      const merlon = cached('merlon', () => new THREE.BoxGeometry(0.075, 0.07, 0.075));
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        add(merlon, Math.cos(a) * 0.125, 0.555, Math.sin(a) * 0.125);
      }
      height = 0.6;
      break;
    }
    case 'knight': {
      add(cached('knightBase', () => lathe([...BASE, [0.18, 0.1], [0.16, 0.15], [0, 0.15]])));
      add(cached('horse', horseHeadGeometry));
      const eye = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.2 });
      const eyeGeo = cached('eye', () => new THREE.SphereGeometry(0.022, 10, 8));
      [-1, 1].forEach(s => {
        const e = new THREE.Mesh(eyeGeo, eye);
        e.position.set(s * 0.085, 0.49, 0.08);
        parts.push(e);
      });
      height = 0.66;
      break;
    }
    case 'bishop':
      add(cached('bishop', () => lathe([...BASE, [0.15, 0.1], [0.1, 0.16], [0.075, 0.34], [0.12, 0.37], [0.12, 0.39],
        [0.07, 0.4], [0.1, 0.46], [0.11, 0.52], [0.09, 0.58], [0.05, 0.62], [0, 0.64]])));
      add(cached('ball35', () => new THREE.SphereGeometry(0.035, 12, 10)), 0, 0.67, 0);
      height = 0.71;
      break;
    case 'queen': {
      add(cached('queen', () => lathe([...BASE, [0.15, 0.1], [0.1, 0.16], [0.075, 0.38], [0.13, 0.42], [0.13, 0.44],
        [0.08, 0.46], [0.11, 0.56], [0.14, 0.6], [0.06, 0.6], [0, 0.62]])));
      const bead = cached('bead', () => new THREE.SphereGeometry(0.03, 10, 8));
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        add(bead, Math.cos(a) * 0.125, 0.625, Math.sin(a) * 0.125);
      }
      add(cached('ball50', () => new THREE.SphereGeometry(0.05, 14, 10)), 0, 0.66, 0);
      height = 0.71;
      break;
    }
    case 'king': {
      add(cached('king', () => lathe([...BASE, [0.15, 0.1], [0.1, 0.16], [0.08, 0.4], [0.13, 0.44], [0.13, 0.46],
        [0.085, 0.48], [0.11, 0.58], [0.14, 0.62], [0.1, 0.65], [0, 0.67]])));
      add(cached('crossV', () => new THREE.BoxGeometry(0.045, 0.16, 0.045)), 0, 0.75, 0);
      add(cached('crossH', () => new THREE.BoxGeometry(0.13, 0.045, 0.045)), 0, 0.77, 0);
      height = 0.83;
      break;
    }
    default: // ficha clásica (peón)
      add(cached('pawn', () => lathe([...BASE, [0.14, 0.11], [0.1, 0.16], [0.085, 0.3], [0.13, 0.33], [0.13, 0.36], [0.07, 0.38], [0, 0.38]])));
      add(cached('pawnHead', () => new THREE.SphereGeometry(0.115, 24, 16)), 0, 0.47, 0);
      height = 0.58;
  }
  parts.forEach(m => { m.castShadow = true; });
  return { parts, height };
}

/** Tamaño de las fichas (más grandes para que se distingan bien, sobre todo en celular). */
export const PAWN_SCALE = 1.32;

export class Pawn {
  /** piece: 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king' */
  constructor(scene, color, piece = 'pawn') {
    this.group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.15 });
    this.colorCss = typeof color === 'number' ? '#' + color.toString(16).padStart(6, '0') : String(color);
    const { parts, height } = buildPiece(piece, mat);
    this.piece = piece;
    this.height = height;
    this.worldHeight = height * PAWN_SCALE;   // altura real en el tablero
    this.inner = new THREE.Group();   // para squash & stretch
    this.inner.add(...parts);
    this.group.add(this.inner);
    this.group.scale.setScalar(PAWN_SCALE);
    scene.add(this.group);
  }

  get position() { return this.group.position; }

  /** Salto parabólico hacia un punto. */
  async hopTo(target, duration = 0.26, height = 0.5) {
    const from = this.group.position.clone();
    await tween(duration, (e, t) => {
      this.group.position.lerpVectors(from, target, e);
      this.group.position.y = THREE.MathUtils.lerp(from.y, target.y, e) + Math.sin(Math.PI * t) * height;
      const s = 1 + Math.sin(Math.PI * t) * 0.12;
      this.inner.scale.set(1 / Math.sqrt(s), s, 1 / Math.sqrt(s));
    }, ease.inOutSine);
    this.group.position.copy(target);
    await this.squash();
  }

  squash() {
    return tween(0.12, (e, t) => {
      const s = 1 - Math.sin(Math.PI * t) * 0.18;
      this.inner.scale.set(1 / Math.sqrt(s), s, 1 / Math.sqrt(s));
    }).then(() => this.inner.scale.set(1, 1, 1));
  }

  /** Desliza a un punto (para reacomodar fichas). */
  slideTo(target, duration = 0.2) {
    const from = this.group.position.clone();
    return tween(duration, e => this.group.position.lerpVectors(from, target, e), ease.outCubic);
  }

  /** Recorre una curva 3D (escalera o serpiente). */
  async followCurve(curve, duration, { reverse = false, lift = 0, wobble = 0 } = {}) {
    await tween(duration, (e, t) => {
      const u = reverse ? 1 - e : e;
      const p = curve.getPointAt(Math.min(1, Math.max(0, u)));
      this.group.position.set(p.x, p.y + lift, p.z);
      if (wobble) this.group.rotation.z = Math.sin(t * Math.PI * 10) * wobble * (1 - t);
    }, ease.inOutCubic);
    this.group.rotation.z = 0;
  }

  async celebrate(times = 3) {
    for (let i = 0; i < times; i++) {
      const base = this.group.position.clone();
      await tween(0.45, (e, t) => {
        this.group.position.y = base.y + Math.sin(Math.PI * t) * 0.9;
        this.group.rotation.y = e * Math.PI * 2;
      }, ease.linear);
      this.group.position.copy(base);
    }
    this.group.rotation.y = 0;
  }

  /** Se mete girando dentro de la tubería. */
  async sinkInto() {
    const from = this.group.position.clone();
    await tween(0.6, e => {
      this.group.position.y = from.y - e * 0.85;
      this.group.scale.setScalar(PAWN_SCALE * (1 - 0.5 * e));
      this.group.rotation.y = e * Math.PI * 4;
    }, ease.inOutCubic);
    this.group.visible = false;
    this.group.rotation.y = 0;
  }

  /** Sale disparada de otra tubería. */
  async popOut(top) {
    this.group.visible = true;
    this.group.position.set(top.x, top.y - 0.85, top.z);
    await tween(0.35, e => {
      this.group.position.y = top.y - 0.85 + e * 2.0;
      this.group.scale.setScalar(PAWN_SCALE * (0.5 + 0.5 * e));
    }, ease.outCubic);
    await tween(0.3, e => { this.group.position.y = top.y + 1.15 * (1 - e); }, t => t * t);
    this.group.position.copy(top);
    this.group.scale.setScalar(PAWN_SCALE);
    await this.squash();
  }

  /** Sale volando de regreso a la salida (perdió un duelo). */
  async flyTo(target) {
    const from = this.group.position.clone();
    const dist = from.distanceTo(target);
    await tween(0.9 + dist * 0.03, (e, t) => {
      this.group.position.lerpVectors(from, target, e);
      this.group.position.y = THREE.MathUtils.lerp(from.y, target.y, e) + Math.sin(Math.PI * t) * (2 + dist * 0.15);
      this.group.rotation.x = e * Math.PI * 4;
    }, ease.inOutSine);
    this.group.rotation.x = 0;
    this.group.position.copy(target);
    await this.squash();
  }

  /** Sale disparada por la cuchara-catapulta: arco alto, girando, y aterriza. */
  async launchTo(target) {
    const from = this.group.position.clone();
    const dist = Math.hypot(target.x - from.x, target.z - from.z);
    const h = 2.6 + dist * 0.32;
    await tween(1.0 + dist * 0.05, (e, t) => {
      this.group.position.set(
        from.x + (target.x - from.x) * t,
        THREE.MathUtils.lerp(from.y, target.y, t) + 4 * h * t * (1 - t),
        from.z + (target.z - from.z) * t);
      this.group.rotation.x = t * Math.PI * 4;
      this.group.rotation.z = Math.sin(t * Math.PI * 2) * 0.4;
    }, ease.linear);
    this.group.rotation.set(0, 0, 0);
    this.group.position.copy(target);
    await this.squash();
  }

  /** Bloque de hielo alrededor de la ficha (congelada). */
  setFrozen(on) {
    if (on && !this.ice) {
      this.ice = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, this.height + 0.14, 0.62),
        new THREE.MeshStandardMaterial({
          color: 0xaee9ff, transparent: true, opacity: 0.45, roughness: 0.05, metalness: 0.1,
          emissive: 0x3aa6d8, emissiveIntensity: 0.25,
        })
      );
      this.ice.position.y = (this.height + 0.14) / 2;
      this.group.add(this.ice);
    }
    if (this.ice) this.ice.visible = on;
  }

  /**
   * Globito con las casillas que le faltan por recorrer (n = null lo quita).
   * Se dibuja encima de la ficha y siempre mira a la cámara.
   */
  setCounter(n) {
    if (n == null) {
      if (this.counter) {
        this.group.remove(this.counter);
        this.counter.material.map.dispose();
        this.counter.material.dispose();
        this.counter = null;
      }
      return;
    }
    if (!this.counter) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.counter = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      this.counter.renderOrder = 20;
      this.counter.scale.set(0.62, 0.62, 1);
      this.counter.position.y = this.height + 0.5;
      this.counter.userData.canvas = canvas;
      this.group.add(this.counter);
    }
    const c = this.counter.userData.canvas;
    const g = c.getContext('2d');
    g.clearRect(0, 0, 128, 128);
    g.fillStyle = '#ffffff';
    g.strokeStyle = this.colorCss || '#ff7a3d';
    g.lineWidth = 10;
    g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2); g.fill(); g.stroke();
    g.fillStyle = '#1f2340';
    g.font = `bold ${n >= 10 ? 62 : 74}px Fredoka, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n), 64, 70);
    this.counter.material.map.needsUpdate = true;
  }

  /** Aturdido 💫: estrellitas girando sobre la cabeza mientras no se puede mover. */
  setStunned(on) {
    if (on && !this.stars) {
      this.stars = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: 0xffd93b, emissive: 0xffb300, emissiveIntensity: 0.8, roughness: 0.3 });
      const geo = new THREE.OctahedronGeometry(0.06, 0);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        const st = new THREE.Mesh(geo, mat);
        st.position.set(Math.cos(a) * 0.24, Math.sin(i * 1.7) * 0.03, Math.sin(a) * 0.24);
        this.stars.add(st);
      }
      this.stars.position.y = this.height + 0.12;
      // gira solo en cada cuadro (el grupo no tiene su propio "update")
      const spin = this.stars.children[0];
      spin.onBeforeRender = () => {
        const t = performance.now() / 1000;
        this.stars.rotation.y = t * 3;
        this.stars.children.forEach((c, i) => { c.rotation.x = t * 4 + i; c.rotation.z = t * 3 + i; });
      };
      this.group.add(this.stars);
    }
    if (this.stars) this.stars.visible = on;
  }

  /** Le pega una bala o una explosión: se sacude y se tambalea. */
  async knock() {
    const from = this.group.position.clone();
    await tween(0.7, (e, t) => {
      const k = 1 - t;
      this.group.rotation.z = Math.sin(t * Math.PI * 8) * 0.45 * k;
      this.group.rotation.x = Math.sin(t * Math.PI * 6 + 1) * 0.3 * k;
      this.group.position.y = from.y + Math.abs(Math.sin(t * Math.PI * 2)) * 0.35 * k;
    });
    this.group.rotation.set(0, 0, 0);
    this.group.position.copy(from);
  }
}
