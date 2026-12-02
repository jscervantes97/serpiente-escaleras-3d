// Vista del dado al centro de la pantalla: un lienzo 3D aparte, con fondo transparente,
// que aparece al lanzar y se desvanece después de mostrar el resultado.
import * as THREE from 'three';

export class DiceView {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    this.camera.position.set(0, 6.4, 4.4);
    this.camera.lookAt(0, 0.55, 0);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404060, 1.4));
    const key = new THREE.DirectionalLight(0xfff2dd, 2.2);
    key.position.set(-2.5, 7, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 1, far: 20 });
    key.shadow.bias = -0.0005;
    this.scene.add(key);

    this.visible = false;
    this.hideTimer = null;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const s = Math.round(Math.min(window.innerWidth * 0.82, window.innerHeight * 0.56, 460));
    this.container.style.width = `${s}px`;
    this.container.style.height = `${s}px`;
    this.renderer.setSize(s, s);
    this.camera.aspect = 1;
    this.camera.updateProjectionMatrix();
  }

  show() {
    clearTimeout(this.hideTimer);
    clearTimeout(this.offTimer);
    this.visible = true;
    this.container.classList.add('show');
  }

  /** Deja ver el resultado un momento y luego desvanece. */
  hideSoon(ms = 900) {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.container.classList.remove('show');
      this.offTimer = setTimeout(() => { this.visible = false; }, 350);
    }, ms);
  }

  render() {
    if (this.visible) this.renderer.render(this.scene, this.camera);
  }
}
