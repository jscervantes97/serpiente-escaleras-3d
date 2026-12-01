import * as THREE from 'three';

const COLORS = [0xe63946, 0x3a86ff, 0x2ec27e, 0xffc300, 0xff7a3d, 0xc77dff, 0xffffff];

export class Confetti {
  constructor(scene) {
    this.scene = scene;
    this.pieces = [];
    this.geo = new THREE.PlaneGeometry(0.12, 0.2);
  }

  burst(origin, count = 260) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: COLORS[i % COLORS.length], side: THREE.DoubleSide, roughness: 0.5,
      });
      const m = new THREE.Mesh(this.geo, mat);
      m.position.copy(origin);
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 4;
      m.userData = {
        v: new THREE.Vector3(Math.cos(a) * sp, 6 + Math.random() * 7, Math.sin(a) * sp),
        r: new THREE.Vector3(Math.random() * 10, Math.random() * 10, Math.random() * 10),
        life: 5 + Math.random() * 2,
      };
      this.scene.add(m);
      this.pieces.push(m);
    }
  }

  update(dt) {
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i];
      const d = p.userData;
      d.v.y -= 9.8 * dt * 0.6;
      d.v.multiplyScalar(0.985);
      p.position.addScaledVector(d.v, dt);
      p.rotation.x += d.r.x * dt;
      p.rotation.y += d.r.y * dt;
      p.rotation.z += d.r.z * dt;
      if (p.position.y < -0.45) { p.position.y = -0.45; d.v.set(0, 0, 0); d.r.set(0, 0, 0); }
      d.life -= dt;
      if (d.life <= 0) {
        this.scene.remove(p);
        p.material.dispose();
        this.pieces.splice(i, 1);
      }
    }
  }

  clear() {
    this.pieces.forEach(p => { this.scene.remove(p); p.material.dispose(); });
    this.pieces = [];
  }
}
