import * as THREE from 'three';
import { tween, ease } from './utils.js';

const PROFILE = [
  [0, 0], [0.24, 0], [0.25, 0.035], [0.22, 0.07], [0.14, 0.11], [0.1, 0.16],
  [0.085, 0.3], [0.13, 0.33], [0.13, 0.36], [0.07, 0.38], [0, 0.38],
].map(([x, y]) => new THREE.Vector2(x, y));

const pawnGeo = new THREE.LatheGeometry(PROFILE, 32);
const headGeo = new THREE.SphereGeometry(0.115, 24, 16);

export class Pawn {
  constructor(scene, color) {
    this.group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.15 });
    const body = new THREE.Mesh(pawnGeo, mat);
    const head = new THREE.Mesh(headGeo, mat);
    head.position.y = 0.47;
    body.castShadow = head.castShadow = true;
    this.inner = new THREE.Group();   // para squash & stretch
    this.inner.add(body, head);
    this.group.add(this.inner);
    this.group.scale.setScalar(0.95);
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
      this.group.scale.setScalar(0.95 * (1 - 0.5 * e));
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
      this.group.scale.setScalar(0.95 * (0.5 + 0.5 * e));
    }, ease.outCubic);
    await tween(0.3, e => { this.group.position.y = top.y + 1.15 * (1 - e); }, t => t * t);
    this.group.position.copy(top);
    this.group.scale.setScalar(0.95);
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
        new THREE.BoxGeometry(0.62, 0.72, 0.62),
        new THREE.MeshStandardMaterial({
          color: 0xaee9ff, transparent: true, opacity: 0.45, roughness: 0.05, metalness: 0.1,
          emissive: 0x3aa6d8, emissiveIntensity: 0.25,
        })
      );
      this.ice.position.y = 0.36;
      this.group.add(this.ice);
    }
    if (this.ice) this.ice.visible = on;
  }
}
