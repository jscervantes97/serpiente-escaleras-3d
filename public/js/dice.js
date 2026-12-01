import * as THREE from 'three';
import { tween, ease, randInt } from './utils.js';

// Orden de caras en BoxGeometry: +x, -x, +y, -y, +z, -z
// Caras opuestas suman 7.
const FACE_VALUES = [3, 4, 1, 6, 2, 5];

// Rotación (orden YXZ) que deja cada valor apuntando hacia arriba (+y)
const FACE_UP = {
  1: [0, 0],
  6: [Math.PI, 0],
  3: [0, Math.PI / 2],
  4: [0, -Math.PI / 2],
  2: [-Math.PI / 2, 0],
  5: [Math.PI / 2, 0],
};

const PIPS = {
  1: [[0.5, 0.5]],
  2: [[0.27, 0.27], [0.73, 0.73]],
  3: [[0.25, 0.25], [0.5, 0.5], [0.75, 0.75]],
  4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
  5: [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]],
  6: [[0.27, 0.22], [0.73, 0.22], [0.27, 0.5], [0.73, 0.5], [0.27, 0.78], [0.73, 0.78]],
};

function faceTexture(value) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#fffdf7';
  g.fillRect(0, 0, 256, 256);
  // borde suave para simular esquinas redondeadas
  const grad = g.createRadialGradient(128, 128, 90, 128, 128, 190);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.18)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = value === 1 ? '#e63946' : '#1f2340';
  const r = value === 1 ? 30 : 22;
  for (const [x, y] of PIPS[value]) {
    g.beginPath();
    g.arc(x * 256, y * 256, r, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

const LAYOUTS = {
  1: [[0, 0]],
  2: [[-0.56, 0], [0.56, 0]],
  3: [[-0.56, 0.38], [0.56, 0.38], [0, -0.6]],
};

export class Dice {
  constructor(scene) {
    this.size = 0.9;
    this.group = new THREE.Group();   // bandeja + dados (se mueve junto al tablero)
    scene.add(this.group);
    this.minZ = -100; this.maxZ = 100; this.mobile = false;

    const tray = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 1.6, 0.16, 48),
      new THREE.MeshStandardMaterial({ color: 0x3b2a20, roughness: 0.8 })
    );
    tray.position.y = -0.08;
    tray.receiveShadow = true;
    tray.castShadow = true;
    const felt = new THREE.Mesh(
      new THREE.CircleGeometry(1.35, 48),
      new THREE.MeshStandardMaterial({ color: 0x1b7a4a, roughness: 1 })
    );
    felt.rotation.x = -Math.PI / 2;
    felt.position.y = 0.002;
    felt.receiveShadow = true;
    this.group.add(tray, felt);

    const mats = FACE_VALUES.map(v => new THREE.MeshStandardMaterial({ map: faceTexture(v), roughness: 0.35 }));
    const geo = new THREE.BoxGeometry(this.size, this.size, this.size);
    this.meshes = [];
    this.rests = [];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(geo, mats);
      m.rotation.order = 'YXZ';
      m.castShadow = true;
      this.group.add(m);
      this.meshes.push(m);
      this.rests.push(new THREE.Vector3());
    }
    this.rolling = false;
    this.setCount(1);
  }

  get mesh() { return this.meshes[0]; }

  /** Cuántos dados se usan (1 a 3). */
  setCount(n) {
    this.count = Math.min(3, Math.max(1, n));
    this.meshes.forEach((m, i) => {
      m.visible = i < this.count;
      if (!m.visible) return;
      const [x, z] = LAYOUTS[this.count][i];
      this.rests[i].set(x, this.size / 2, z);
      m.position.copy(this.rests[i]);
      this.setFace(m, randInt(1, 6), Math.random() - 0.5);
    });
  }

  /** Coloca la bandeja a la derecha del tablero, cerca de la salida. */
  placeFor(board) {
    this.minZ = -board.halfZ + 1;
    this.maxZ = board.halfZ - 1.9;
    this.mobile = board.rows > 10;   // en tableros largos los dados acompañan a la ficha
    this.group.position.set(board.halfX + 3.1, -0.42, this.maxZ);
  }

  moveToZ(z) {
    if (!this.mobile) return Promise.resolve();
    const tz = THREE.MathUtils.clamp(z, this.minZ, this.maxZ);
    const from = this.group.position.z;
    if (Math.abs(tz - from) < 0.05) return Promise.resolve();
    return tween(0.5, e => { this.group.position.z = from + (tz - from) * e; }, ease.inOutCubic);
  }

  setFace(mesh, value, yaw = 0) {
    const [x, z] = FACE_UP[value];
    mesh.rotation.set(x, yaw, z);
  }

  /**
   * Lanza los dados activos y los hace caer en `values` (los decide el motor/servidor).
   * Si no se pasan valores, se eligen al azar. Devuelve los valores.
   */
  async roll(values) {
    if (values && values.length !== this.count) this.setCount(values.length);
    const vals = values || Array.from({ length: this.count }, () => randInt(1, 6));
    this.rolling = true;
    const active = this.meshes.slice(0, this.count);
    await Promise.all(active.map((m, i) => this.rollOne(m, this.rests[i], i, vals[i])));
    this.rolling = false;
    return vals;
  }

  async rollOne(mesh, rest, i, value) {
    const [fx, fz] = FACE_UP[value];
    const yaw = (Math.random() - 0.5) * 1.2;
    const target = new THREE.Vector3(fx, yaw, fz);
    const extra = new THREE.Vector3(
      Math.PI * 2 * randInt(2, 3) * (Math.random() < 0.5 ? -1 : 1),
      Math.PI * 2 * randInt(1, 2),
      Math.PI * 2 * randInt(2, 3) * (Math.random() < 0.5 ? -1 : 1)
    );
    const spread = this.count === 1 ? 0.8 : 0.25;
    const drift = new THREE.Vector3((Math.random() - 0.5) * spread, 0, (Math.random() - 0.5) * spread);
    const height = 2.2 - i * 0.25;

    await tween(1.05 + i * 0.12, (e, t) => {
      const k = 1 - e;
      mesh.rotation.set(target.x + extra.x * k, target.y + extra.y * k, target.z + extra.z * k);
      const bounce = Math.abs(Math.sin(t * Math.PI * 3)) * Math.pow(1 - t, 1.4) * height;
      mesh.position.set(
        rest.x + drift.x * Math.sin(t * Math.PI),
        rest.y + bounce,
        rest.z + drift.z * Math.sin(t * Math.PI)
      );
    }, ease.outCubic);

    mesh.rotation.set(target.x, target.y, target.z);
    mesh.position.copy(rest);
    return value;
  }
}
