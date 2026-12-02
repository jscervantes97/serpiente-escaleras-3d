import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Board } from './board.js';
import { Dice } from './dice.js';
import { Confetti } from './confetti.js';
import { Presenter } from './presenter.js';
import { LocalMatch } from './local.js';
import { OnlineClient } from './online.js';
import { createUI } from './ui.js';
import { sfx } from './audio.js';
import { settings, tween, ease, $, esc } from './utils.js';
import { PLAYER_COLORS, BOARD_SIZES, DUEL_MODES, generateLayout, maxDiceFor } from './config.js';

/* =========================================================
   Escena, cámara, luces
   ========================================================= */
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
$('#scene').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 400);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 4;
controls.maxDistance = 32;
controls.maxPolarAngle = Math.PI * 0.46;

scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x2a2230, 1.1));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
sun.castShadow = true;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
const rim = new THREE.DirectionalLight(0x8fb8ff, 0.6);
rim.position.set(8, 6, -10);
scene.add(rim);

const dice = new Dice(scene);
const confetti = new Confetti(scene);

const ring = new THREE.Mesh(
  new THREE.TorusGeometry(0.33, 0.035, 12, 48),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 })
);
ring.rotation.x = -Math.PI / 2;
ring.visible = false;
scene.add(ring);

const ui = createUI({ onTurnColor: hex => ring.material.color.set(hex) });
const presenter = new Presenter({ scene, dice, confetti, ui });

/* =========================================================
   Tablero
   ========================================================= */
let board = null;
const HOME_OFFSET = new THREE.Vector3(0, 12, 10.5);
const isPhone = () => Math.min(window.innerWidth, window.innerHeight) < 600;

function homeTarget() { return new THREE.Vector3(0.8, 0, board && board.rows > 10 ? 0 : 0.6); }
function homeCameraPosition() {
  const aspect = window.innerWidth / window.innerHeight;
  let k = aspect < 1 ? 1.3 / aspect : aspect < 1.4 ? 1.15 : 1;
  if (board) k *= Math.pow(board.rows / 10, 0.8);
  return homeTarget().add(HOME_OFFSET.clone().multiplyScalar(k));
}

function fitShadows() {
  const h = Math.max(board.cols, board.rows) / 2 + 4;
  const cam = sun.shadow.camera;
  Object.assign(cam, { left: -h, right: h, top: h, bottom: -h, near: 1, far: h * 4 + 30 });
  cam.updateProjectionMatrix();
  const size = board.rows > 10 && !isPhone() ? 4096 : 2048;
  if (sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  sun.position.set(-6, 14, 8).normalize().multiplyScalar(h + 16);
  sun.target.position.set(0, 0, 0);
}

/** Construye el tablero desde un layout (local: aleatorio; en línea: el del servidor). */
function buildBoard(layout) {
  stopLocal();
  presenter.clear();
  ring.visible = false;
  if (board) board.dispose();
  board = new Board(scene, layout);
  dice.placeFor(board);
  fitShadows();
  controls.maxDistance = Math.max(32, homeCameraPosition().distanceTo(homeTarget()) * 1.4);
  camera.position.copy(homeCameraPosition());
  controls.target.copy(homeTarget());
  controls.update();
  return board;
}

/* =========================================================
   Pantallas
   ========================================================= */
let screen = 'home';
let mode = 'local';            // 'local' | 'online'
const SCREENS = ['home', 'setup', 'lobby', 'room'];

function showScreen(name) {
  screen = name;
  SCREENS.forEach(s => $('#' + s).classList.toggle('hidden', s !== name));
  $('#hud').classList.toggle('hidden', name !== 'game');
  if (name !== 'game') {
    $('#win').classList.add('hidden');
    ui.duel.hide();
    ring.visible = false;
  }
  if (name === 'lobby' && online.pendingJoin) $('#join-code').value = online.pendingJoin;
}

document.querySelectorAll('[data-go]').forEach(b =>
  b.addEventListener('click', () => {
    if (b.dataset.go === 'home' && screen === 'lobby' && online.room) online.leaveRoom();
    showScreen(b.dataset.go);
  }));

$('#btn-local').addEventListener('click', () => { sfx.unlock(); showScreen('setup'); });
$('#btn-online').addEventListener('click', () => { sfx.unlock(); showScreen(online.room ? 'room' : 'lobby'); });

function enterGame(b, resumed = false) {
  showScreen('game');
  ring.visible = true;
  $('#players-panel').classList.toggle('collapsed', isPhone() && presenter.players.length > 3);
  if (b.rows > 10 || isPhone()) {
    setFollow(true);
    const from = resumed && presenter.focus ? presenter.focus.position.clone().setY(0) : b.cellPosition(0).setY(0);
    flyCamera(from, new THREE.Vector3(0, isPhone() ? 10 : 8.5, isPhone() ? 9.5 : 8));
  } else {
    resetView();
  }
}

/* =========================================================
   Modo local
   ========================================================= */
let local = null;
function stopLocal() { if (local) { local.stop(); local = null; } }

const saved = (() => { try { return JSON.parse(localStorage.getItem('sye3d') || 'null'); } catch { return null; } })();
let playerCount = Math.min(saved?.count || 2, PLAYER_COLORS.length);
let boardSize = BOARD_SIZES.includes(saved?.size) ? saved.size : 100;
let diceCount = Math.min(saved?.dice || 1, maxDiceFor(boardSize));
const playerDraft = PLAYER_COLORS.map((c, i) => ({
  name: saved?.players?.[i]?.name || `Jugador ${i + 1}`,
  cpu: saved?.players?.[i]?.cpu ?? i > 0,
}));
if (saved) {
  $('#opt-bounce').checked = saved.bounce ?? true;
  $('#opt-six').checked = saved.six ?? true;
  $('#opt-duel').checked = saved.duel ?? true;
  if (saved.duelMode) $('#opt-duel-mode').value = saved.duelMode;
}

function renderSetupRows() {
  document.querySelectorAll('#player-count button').forEach(b =>
    b.classList.toggle('active', +b.dataset.n === playerCount));
  document.querySelectorAll('#board-size button').forEach(b =>
    b.classList.toggle('active', +b.dataset.t === boardSize));
  $('#player-rows').innerHTML = playerDraft.slice(0, playerCount).map((p, i) => `
    <div class="player-row">
      <span class="dot" style="background:${PLAYER_COLORS[i].css}"></span>
      <input data-i="${i}" maxlength="14" value="${esc(p.name)}" aria-label="Nombre del jugador ${i + 1}" />
      <select data-i="${i}" aria-label="Tipo de jugador ${i + 1}">
        <option value="human" ${!p.cpu ? 'selected' : ''}>Humano</option>
        <option value="cpu" ${p.cpu ? 'selected' : ''}>CPU</option>
      </select>
    </div>`).join('');
  $('#player-rows').querySelectorAll('input').forEach(inp =>
    inp.addEventListener('input', e => { playerDraft[+e.target.dataset.i].name = e.target.value; }));
  $('#player-rows').querySelectorAll('select').forEach(sel =>
    sel.addEventListener('change', e => { playerDraft[+e.target.dataset.i].cpu = e.target.value === 'cpu'; }));
}

function renderDuelMode() {
  const v = $('#opt-duel-mode').value;
  const on = $('#opt-duel').checked;
  $('#duel-mode-row').classList.toggle('disabled', !on);
  $('#duel-mode-desc').textContent = !on ? '' : v === 'random'
    ? 'En cada duelo gira una ruleta: 🏠 regreso a casa, ↕️ avance y retroceso o ❄️ congelado.'
    : DUEL_MODES[v].desc;
}

function renderDice() {
  const max = maxDiceFor(boardSize);
  diceCount = Math.min(diceCount, max);
  $('#dice-block').classList.toggle('hidden', max <= 1);
  document.querySelectorAll('#dice-count button').forEach(b => {
    b.classList.toggle('off', +b.dataset.d > max);
    b.classList.toggle('active', +b.dataset.d === diceCount);
  });
  $('#dice-note').textContent = `Tablero de ${boardSize}: máximo ${max} dados. Se suman para avanzar.`;
  dice.setCount(diceCount);
}

$('#opt-duel').addEventListener('change', renderDuelMode);
$('#opt-duel-mode').addEventListener('change', renderDuelMode);
$('#dice-count').addEventListener('click', e => {
  const d = e.target.dataset.d;
  if (!d) return;
  diceCount = +d;
  renderDice();
});
$('#player-count').addEventListener('click', e => {
  const n = e.target.dataset.n;
  if (!n) return;
  playerCount = +n;
  renderSetupRows();
});
$('#board-size').addEventListener('click', e => {
  const t = e.target.dataset.t;
  if (!t || +t === boardSize) return;
  boardSize = +t;
  renderSetupRows();
  buildBoard(generateLayout(boardSize));   // vista previa detrás del menú
  renderDice();
});

const SPEEDS = [1, 1.8, 3.5];
function setSpeed(s) {
  settings.speed = s;
  document.querySelectorAll('#speed button').forEach(b => b.classList.toggle('active', +b.dataset.s === s));
  $('#btn-speed').textContent = `${SPEEDS.indexOf(s) + 1}x`;
}
$('#speed').addEventListener('click', e => { const s = e.target.dataset.s; if (s) setSpeed(+s); });
$('#btn-speed').addEventListener('click', () => setSpeed(SPEEDS[(SPEEDS.indexOf(settings.speed) + 1) % SPEEDS.length]));

let lastLocal = null;
function startLocal() {
  sfx.unlock();
  const configs = playerDraft.slice(0, playerCount).map((p, i) => ({
    name: p.name.trim() || `Jugador ${i + 1}`, cpu: p.cpu, color: i,
  }));
  const options = {
    bounce: $('#opt-bounce').checked,
    sixExtra: $('#opt-six').checked,
    duels: $('#opt-duel').checked,
    duelMode: $('#opt-duel-mode').value,
    dice: diceCount,
  };
  try {
    localStorage.setItem('sye3d', JSON.stringify({
      count: playerCount, size: boardSize, players: playerDraft, dice: diceCount,
      bounce: options.bounce, six: options.sixExtra, duel: options.duels, duelMode: options.duelMode,
    }));
  } catch { /* sin almacenamiento */ }
  lastLocal = { configs, options };
  launchLocal();
}

function launchLocal() {
  mode = 'local';
  buildBoard(generateLayout(boardSize));   // reparto nuevo al azar en cada partida
  local = new LocalMatch(presenter);
  local.start(board, lastLocal.configs, lastLocal.options);
  $('#btn-again').disabled = false;
  $('#btn-again').textContent = 'Jugar de nuevo';
  $('#btn-tomenu').textContent = 'Menú';
  enterGame(board);
}

$('#btn-start').addEventListener('click', startLocal);

/* =========================================================
   Modo en línea
   ========================================================= */
const online = new OnlineClient({
  presenter, ui,
  buildBoard: layout => buildBoard(layout),
  showScreen,
  currentScreen: () => screen,
  enterGame: (b, resumed) => {
    mode = 'online';
    online.updateWinButtons();
    enterGame(b, resumed);
  },
});

/* =========================================================
   Botones del juego
   ========================================================= */
function requestAct() {
  sfx.unlock();
  if (screen !== 'game') return;
  if (mode === 'local') local?.requestAct();
  else online.requestAct();
}
ui.onAct = requestAct;
$('#btn-roll').addEventListener('click', requestAct);

$('#btn-again').addEventListener('click', () => {
  if (mode === 'local') launchLocal();
  else online.backToRoom();
});
$('#btn-tomenu').addEventListener('click', () => {
  if (mode === 'local') { stopLocal(); presenter.clear(); showScreen('setup'); resetView(); }
  else online.leaveRoom();
});

let exitArmed = 0;
$('#btn-menu').addEventListener('click', () => {
  if (mode === 'online') {
    // evitar salir por accidente de una partida en línea
    if (Date.now() - exitArmed > 2500) {
      exitArmed = Date.now();
      ui.toast('¿Salir de la partida?', 'Pulsa ☰ otra vez para salir');
      return;
    }
    online.leaveRoom();
  } else {
    stopLocal();
    presenter.clear();
    showScreen('setup');
    renderSetupRows();
  }
  resetView();
});

$('#rank-toggle').addEventListener('click', () => $('#players-panel').classList.toggle('collapsed'));

/* ---------- Cámara ---------- */
let follow = false;
function setFollow(v) {
  follow = v;
  $('#btn-follow').classList.toggle('on', follow);
}
$('#btn-follow').addEventListener('click', () => setFollow(!follow));

function flyCamera(target, offset) {
  const fromPos = camera.position.clone(), fromTarget = controls.target.clone();
  const toPos = target.clone().add(offset);
  return tween(0.8, e => {
    camera.position.lerpVectors(fromPos, toPos, e);
    controls.target.lerpVectors(fromTarget, target, e);
  }, ease.inOutCubic);
}

function resetView() {
  setFollow(false);
  const t = homeTarget();
  flyCamera(t, homeCameraPosition().sub(t));
}
$('#btn-view').addEventListener('click', resetView);

$('#btn-sound').addEventListener('click', e => {
  const muted = sfx.toggle();
  e.currentTarget.textContent = muted ? '🔇' : '🔊';
});

window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (screen === 'setup' && e.code === 'Enter') return startLocal();
  if (screen !== 'game') return;
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); requestAct(); }
  if (e.code === 'KeyF') setFollow(!follow);
  if (e.code === 'KeyV') resetView();
  if (e.code === 'KeyM') $('#btn-sound').click();
});

/* ---------- Tooltip (sólo con mouse) ---------- */
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const tooltip = $('#tooltip');
renderer.domElement.addEventListener('pointermove', e => {
  if (!board || e.pointerType !== 'mouse') return;
  mouse.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const hit = raycaster.intersectObjects(board.tiles, false)[0];
  if (!hit) { tooltip.style.opacity = 0; return; }
  const n = hit.object.userData.n;
  let txt = `Casilla ${n}`;
  if (board.ladders[n]) txt += ` · 🪜 sube a ${board.ladders[n].to}`;
  if (board.snakes[n]) txt += ` · 🐍 baja a ${board.snakes[n].to}`;
  if (board.pipeSet.has(n)) txt += ' · 🟢 tubería sorpresa';
  if (board.mysterySet.has(n)) txt += ' · ❓ casilla misteriosa';
  if (n === board.total - 1) txt += ' · zona final';
  const here = presenter.players.filter(p => p.pos === n).map(p => p.name);
  if (here.length) txt += ` · ${here.join(', ')}`;
  tooltip.textContent = txt;
  tooltip.style.left = Math.min(e.clientX + 14, window.innerWidth - tooltip.offsetWidth - 8) + 'px';
  tooltip.style.top = e.clientY + 14 + 'px';
  tooltip.style.opacity = 1;
});
renderer.domElement.addEventListener('pointerleave', () => { tooltip.style.opacity = 0; });

/* =========================================================
   Bucle principal
   ========================================================= */
const clock = new THREE.Clock();
const tmp = new THREE.Vector3();

function animate() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;

  board?.update(time);
  confetti.update(dt);

  const focus = presenter.focus;
  if (screen === 'game' && focus) {
    ring.visible = focus.visible;
    const p = focus.position;
    ring.position.set(p.x, p.y + 0.02, p.z);
    const s = 1 + Math.sin(time * 5) * 0.08;
    ring.scale.set(s, s, s);
    ring.material.opacity = 0.6 + Math.sin(time * 5) * 0.3;
    if (follow) {
      tmp.copy(p).setY(0);
      const delta = tmp.sub(controls.target).multiplyScalar(0.06);
      controls.target.add(delta);
      camera.position.add(delta);
    }
  }

  if (screen !== 'game' && !dice.rolling) {
    dice.meshes.forEach(m => { if (m.visible) m.rotation.y += dt * 0.6; });
  }

  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', () => setTimeout(onResize, 200));

/* =========================================================
   Arranque
   ========================================================= */
await Promise.race([
  document.fonts?.load('bold 56px Fredoka').catch(() => {}),
  new Promise(r => setTimeout(r, 2000)),
]);
buildBoard(generateLayout(boardSize));
renderSetupRows();
renderDice();
renderDuelMode();
setSpeed(1);
showScreen(online.pendingJoin ? 'lobby' : 'home');
animate();
$('#loading').classList.add('hidden');
