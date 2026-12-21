import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Board } from './board.js';
import { Dice } from './dice.js';
import { DiceView } from './diceview.js';
import { renderBoardConfig, renderShapePicker, renderPathPicker } from './boardconfig.js';
import { Confetti } from './confetti.js';
import { Presenter } from './presenter.js';
import { LocalMatch } from './local.js';
import { OnlineClient } from './online.js';
import { createUI } from './ui.js';
import { sfx } from './audio.js';
import { settings, tween, ease, $, esc } from './utils.js';
import {
  PLAYER_COLORS, BOARD_SIZES, DUEL_MODES, generateLayout, maxDiceFor, validShape, validPath,
  REACTION_EMOJIS, REACTION_PHRASES, REACTION_MAX,
  MAX_PLAYERS, PIECES, pieceBadge, validPiece, validColor, freeColor, BOT_NAMES, botName,
} from './config.js';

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
controls.minDistance = 3;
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

// el dado se lanza al centro de la pantalla (vista aparte), no al final del tablero
const diceView = new DiceView($('#dice-view'));
const dice = new Dice(diceView.scene);
dice.onRollStart = () => diceView.show();
dice.onRollEnd = () => diceView.hideSoon(950);
const confetti = new Confetti(scene);

const ring = new THREE.Mesh(
  new THREE.TorusGeometry(0.44, 0.045, 12, 48),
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
// dirección desde la que mira la cámara (de frente y desde arriba)
const VIEW_DIR = new THREE.Vector3(0, 12, 9).normalize();
const isPhone = () => Math.min(window.innerWidth, window.innerHeight) < 600;

function homeTarget() { return new THREE.Vector3(0, 0, board && board.rows > 10 ? 0 : 0.3); }

/** Distancia para que el tablero (10 de ancho, y hasta 10 filas de fondo) llene la pantalla. */
function homeCameraPosition() {
  const aspect = window.innerWidth / window.innerHeight;
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
  const halfW = Math.min(board ? board.cols : 10, 16) / 2 + 0.9;         // ancho (hasta 16) + marco y salida
  const halfD = (Math.min(board ? board.rows : 10, 10) / 2 + 0.5) * 0.82; // el fondo se ve en perspectiva
  const dist = Math.max(halfW / Math.tan(hfov / 2), halfD / Math.tan(vfov / 2));
  return homeTarget().addScaledVector(VIEW_DIR, dist);
}

/** Vista cercana para seguir a la ficha del turno. */
// ZOOM: 1.5 = tablero y fichas se ven 50% más grandes que antes (8.2 / 8.8 de distancia)
const ZOOM = 1.5;
const followOffset = () => VIEW_DIR.clone().multiplyScalar((isPhone() ? 8.2 : 8.8) / ZOOM);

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
    $('#game-menu').classList.add('hidden');
    toggleReactPanel(false);
    $('#win').classList.add('hidden');
    ui.history.hide();
    ui.clearToasts();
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
// 👤 Mi perfil: lleva al lobby, donde está la tarjeta del perfil (o el formulario para entrar)
$('#btn-myprofile').addEventListener('click', () => {
  sfx.unlock();
  showScreen('lobby');
  const target = online.profile ? $('#profile-card') : $('#profile-form');
  target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (!online.profile) setTimeout(() => $('#lobby-name').focus(), 150);
});
// el resumen del perfil en el inicio abre las estadísticas
$('#profile-chip').addEventListener('click', () => { sfx.unlock(); if (online.profile) online.openStats(); });

function enterGame(b, resumed = false) {
  showScreen('game');
  $('#win').classList.add('hidden');        // "Jugar de nuevo": cerrar la pantalla de victoria
  $('#game-menu').classList.add('hidden');
  ring.visible = true;
  $('#players-panel').classList.toggle('collapsed', isPhone() && presenter.players.length > 3);
  // siempre empieza de cerca siguiendo la ficha del turno (🗺️ muestra todo el tablero)
  setFollow(true);
  const from = resumed && presenter.focus ? presenter.focus.position.clone().setY(0) : b.cellPosition(0).setY(0);
  flyCamera(from, followOffset());
}

/* =========================================================
   Modo local
   ========================================================= */
let local = null;
function stopLocal() { if (local) { local.stop(); local = null; } }

const saved = (() => { try { return JSON.parse(localStorage.getItem('sye3d') || 'null'); } catch { return null; } })();
let playerCount = Math.min(saved?.count || 2, MAX_PLAYERS);
let boardSize = BOARD_SIZES.includes(saved?.size) ? saved.size : BOARD_SIZES[0];
let diceCount = Math.min(saved?.dice || 1, maxDiceFor(boardSize));
// contenido del tablero: null = predeterminado, objeto = personalizado (se guarda por tamaño)
let boardCounts = saved?.countsBySize?.[boardSize] || null;
const countsBySize = { ...(saved?.countsBySize || {}) };
function renderBoardContent() {
  renderBoardConfig($('#board-config'), {
    total: boardSize, counts: boardCounts, editable: true,
    onChange: c => { boardCounts = c; countsBySize[boardSize] = c; renderBoardContent(); },
  });
}
renderBoardContent();
let boardShape = validShape(saved?.shape);
let boardPath = validPath(saved?.path, saved?.shape);   // zigzag o caracol (tableros rectangulares)
function renderShape() {
  renderShapePicker($('#board-shape'), {
    shape: boardShape, editable: true,
    onChange: s => { boardShape = s; renderShape(); },   // el tablero se genera al pulsar ¡Jugar!
  });
  renderPathPicker($('#board-path-wrap'), $('#board-path'), {
    shape: boardShape, path: boardPath, editable: true,
    onChange: v => { boardPath = v; renderShape(); },
  });
}
renderShape();
const playerDraft = Array.from({ length: MAX_PLAYERS }, (_, i) => ({
  name: saved?.players?.[i]?.name || `Jugador ${i + 1}`,
  cpu: saved?.players?.[i]?.cpu ?? i > 0,
  color: validColor(saved?.players?.[i]?.color) ?? i,
  piece: validPiece(saved?.players?.[i]?.piece),
}));

/**
 * Nombres por defecto: los jugadores CPU usan los nombres de bot (el primero siempre "bot 1 tu padre");
 * los humanos "Jugador n".
 * Sólo se cambian los nombres que no escribió el usuario.
 */
function defaultNames() {
  const isDefault = n => !n.trim() || /^(Jugador|Bot) \d+$/.test(n.trim()) || BOT_NAMES.includes(n.trim());
  let bots = 0;
  playerDraft.slice(0, playerCount).forEach((p, i) => {
    if (!isDefault(p.name)) return;            // nombre propio: no se toca ni cuenta
    p.name = p.cpu ? botName(bots++) : `Jugador ${i + 1}`;
  });
}

/** Que los jugadores activos no repitan color. */
function normalizeColors() {
  const taken = new Set();
  playerDraft.slice(0, playerCount).forEach(p => {
    if (taken.has(p.color)) p.color = freeColor(taken);
    taken.add(p.color);
  });
}
if (saved) {
  $('#opt-bounce').checked = saved.bounce ?? true;
  $('#opt-six').checked = saved.six ?? true;
  $('#opt-duel').checked = saved.duel ?? true;
  if (saved.duelMode) $('#opt-duel-mode').value = saved.duelMode;
}

function renderSetupRows() {
  normalizeColors();
  defaultNames();
  document.querySelectorAll('#player-count button').forEach(b =>
    b.classList.toggle('active', +b.dataset.n === playerCount));
  document.querySelectorAll('#board-size button').forEach(b =>
    b.classList.toggle('active', +b.dataset.t === boardSize));
  const pieceOptions = sel => Object.entries(PIECES)
    .map(([k, pc]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${pc.glyph} ${pc.name}</option>`).join('');
  $('#player-rows').innerHTML = playerDraft.slice(0, playerCount).map((p, i) => `
    <div class="player-row">
      <button type="button" class="swatch-btn" data-i="${i}" aria-label="Color del jugador ${i + 1}">${pieceBadge(p.color, p.piece, 'big')}</button>
      <input data-i="${i}" maxlength="14" value="${esc(p.name)}" aria-label="Nombre del jugador ${i + 1}" />
      <select class="piece-sel" data-i="${i}" aria-label="Ficha del jugador ${i + 1}">${pieceOptions(p.piece)}</select>
      <select class="type-sel" data-i="${i}" aria-label="Tipo de jugador ${i + 1}">
        <option value="human" ${!p.cpu ? 'selected' : ''}>Humano</option>
        <option value="cpu" ${p.cpu ? 'selected' : ''}>CPU</option>
      </select>
    </div>`).join('');
  $('#player-rows').querySelectorAll('input').forEach(inp =>
    inp.addEventListener('input', e => { playerDraft[+e.target.dataset.i].name = e.target.value; }));
  $('#player-rows').querySelectorAll('.type-sel').forEach(sel =>
    sel.addEventListener('change', e => { playerDraft[+e.target.dataset.i].cpu = e.target.value === 'cpu'; renderSetupRows(); }));
  $('#player-rows').querySelectorAll('.piece-sel').forEach(sel =>
    sel.addEventListener('change', e => { playerDraft[+e.target.dataset.i].piece = e.target.value; renderSetupRows(); }));
  $('#player-rows').querySelectorAll('.swatch-btn').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); openColorPop(+b.dataset.i, b); }));
}

/* ---------- Paleta de colores (partida local) ---------- */
const colorPop = $('#color-pop');
function openColorPop(i, anchor) {
  const owner = new Map(playerDraft.slice(0, playerCount).map((p, j) => [p.color, j]));
  colorPop.innerHTML = PLAYER_COLORS.map((c, k) => {
    const j = owner.get(k);
    const mark = j != null && j !== i ? esc((playerDraft[j].name.trim() || `J${j + 1}`).slice(0, 1).toUpperCase()) : '';
    return `<button type="button" class="cswatch ${k === playerDraft[i].color ? 'active' : ''}" data-c="${k}"
      style="background:${c.css}" title="${c.name}${mark ? ` (se intercambia con ${esc(playerDraft[j].name)})` : ''}">${mark}</button>`;
  }).join('');
  colorPop.dataset.i = i;
  colorPop.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const w = colorPop.offsetWidth, h = colorPop.offsetHeight;
  colorPop.style.left = `${Math.min(Math.max(8, r.left), window.innerWidth - w - 8)}px`;
  colorPop.style.top = `${r.bottom + h + 8 < window.innerHeight ? r.bottom + 6 : r.top - h - 6}px`;
}
colorPop.addEventListener('click', e => {
  e.stopPropagation();
  const b = e.target.closest('[data-c]');
  if (!b) return;
  const i = +colorPop.dataset.i, c = +b.dataset.c;
  // si otro jugador ya tenía ese color, se intercambian
  const other = playerDraft.slice(0, playerCount).findIndex((p, j) => j !== i && p.color === c);
  if (other >= 0) playerDraft[other].color = playerDraft[i].color;
  playerDraft[i].color = c;
  colorPop.classList.add('hidden');
  renderSetupRows();
});
document.addEventListener('click', () => colorPop.classList.add('hidden'));
$('#setup .card').addEventListener('scroll', () => colorPop.classList.add('hidden'));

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
  boardCounts = countsBySize[boardSize] || null;
  renderBoardContent();
  renderSetupRows();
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

/* ---------- Animación de movimiento (casilla en el menú y en la configuración) ---------- */
function setMoveAnim(on, save = true) {
  settings.moveAnim = on;
  $('#opt-anim').checked = on;
  const b = $('#gm-anim');
  b.textContent = on ? '🏃 Animación de movimiento: activada' : '⚡ Animación de movimiento: desactivada';
  b.setAttribute('aria-pressed', String(on));
  if (save) { try { localStorage.setItem('sye3d-anim', on ? '1' : '0'); } catch { /* sin almacenamiento */ } }
}
setMoveAnim((() => { try { return localStorage.getItem('sye3d-anim') !== '0'; } catch { return true; } })(), false);
$('#opt-anim').addEventListener('change', e => setMoveAnim(e.target.checked));
$('#gm-anim').addEventListener('click', () => setMoveAnim(!settings.moveAnim));

/* ---------- 📜 Historial de la partida ---------- */
function openHistory() {
  if (!presenter.players.length) return;
  ui.history.open(presenter.players, presenter.history);
}
$('#btn-history').addEventListener('click', openHistory);
$('#btn-win-history').addEventListener('click', openHistory);

let lastLocal = null;
function startLocal() {
  sfx.unlock();
  const configs = playerDraft.slice(0, playerCount).map((p, i) => ({
    name: p.name.trim() || (p.cpu ? botName(0) : `Jugador ${i + 1}`), cpu: p.cpu, color: p.color, piece: p.piece,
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
      count: playerCount, size: boardSize, players: playerDraft, dice: diceCount, countsBySize, shape: boardShape, path: boardPath,
      bounce: options.bounce, six: options.sixExtra, duel: options.duels, duelMode: options.duelMode,
    }));
  } catch { /* sin almacenamiento */ }
  lastLocal = { configs, options };
  launchLocal();
}

/* ---------- Pantalla de carga mientras se genera el tablero ---------- */
// espera a que el navegador pinte (con un respaldo por si la pestaña está en segundo plano)
const nextFrame = () => new Promise(r => {
  const t = setTimeout(r, 60);
  requestAnimationFrame(() => { clearTimeout(t); r(); });
});
const LOADING_MIN_MS = 450;   // que se alcance a ver aunque el tablero salga rapidísimo
async function withLoading(text, fn) {
  const el = $('#loading');
  el.querySelector('p').textContent = text;
  el.classList.remove('hidden');
  const t0 = performance.now();
  await nextFrame();
  await nextFrame();   // ya se ve la pantalla de carga: ahora sí, a trabajar
  try {
    return fn();
  } finally {
    await nextFrame();   // el tablero nuevo ya se dibujó
    const left = LOADING_MIN_MS - (performance.now() - t0);
    if (left > 0) await new Promise(r => setTimeout(r, left));
    el.classList.add('hidden');
  }
}

let launching = false;
async function launchLocal() {
  if (launching) return;   // evita generar dos tableros si se pulsa dos veces
  launching = true;
  try {
    mode = 'local';
    stopLocal();
    // el tablero se genera aquí (no mientras se eligen las opciones), con la pantalla de carga visible
    await withLoading('Generando tablero…', () => buildBoard(generateLayout(boardSize, boardCounts, boardShape, boardPath)));
    startLocalMatch();   // la partida empieza ya con el tablero listo y la carga quitada
  } finally {
    launching = false;
  }
}

function startLocalMatch() {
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
  onReact: (p, text) => showReaction(p, text),
  enterGame: (b, resumed) => {
    mode = 'online';
    online.updateWinButtons();
    enterGame(b, resumed);
  },
});

/* =========================================================
   Botones del juego
   ========================================================= */
/** choice: sólo para la ranita robot ({ dir, jumps }); sin choice es "tirar el dado". */
function requestAct(choice) {
  sfx.unlock();
  if (screen !== 'game') return;
  if (!choice && (ui.robot.isChoosing() || ui.wires.isChoosing() || ui.aim.isChoosing())) return;   // con un panel de elección abierto no se tira
  if (mode === 'local') local?.requestAct(choice);
  else online.requestAct(choice);
}
presenter.onRobotChoose = choice => requestAct(choice);
presenter.onSay = (p, text) => showReaction(p, text);   // los bots comentan la jugada
ui.onAct = () => requestAct();
$('#btn-roll').addEventListener('click', () => requestAct());

$('#btn-again').addEventListener('click', () => {
  if (mode === 'local') launchLocal();
  else online.backToRoom();
});
$('#btn-tomenu').addEventListener('click', () => {
  if (mode === 'local') { stopLocal(); presenter.clear(); showScreen('setup'); resetView(); }
  else online.leaveRoom();
});

/* ---------- Menú durante la partida (☰ o Esc) ---------- */
const gameMenu = $('#game-menu');
function openGameMenu() {
  if (screen !== 'game') return;
  $('#gm-main').classList.remove('hidden');
  $('#gm-confirm').classList.add('hidden');
  $('#gm-sound').textContent = sfx.muted ? '🔇 Sonido: apagado' : '🔊 Sonido: activado';
  gameMenu.classList.remove('hidden');
  $('#gm-resume').focus();
}
const closeGameMenu = () => gameMenu.classList.add('hidden');

function exitGame() {
  closeGameMenu();
  if (mode === 'online') {
    online.leaveRoom();
  } else {
    stopLocal();
    presenter.clear();
    showScreen('setup');
    renderSetupRows();
  }
  resetView();
}

$('#btn-menu').addEventListener('click', openGameMenu);
$('#gm-resume').addEventListener('click', closeGameMenu);
$('#gm-view').addEventListener('click', () => { closeGameMenu(); resetView(); });
$('#gm-history').addEventListener('click', () => { closeGameMenu(); openHistory(); });
$('#gm-sound').addEventListener('click', () => {
  $('#btn-sound').click();
  $('#gm-sound').textContent = sfx.muted ? '🔇 Sonido: apagado' : '🔊 Sonido: activado';
});
$('#gm-exit').addEventListener('click', () => {
  $('#gm-note').textContent = mode === 'online'
    ? 'La CPU jugará por ti. Si te arrepientes, puedes volver a entrar con el código de la sala.'
    : 'Esta partida se perderá.';
  $('#gm-main').classList.add('hidden');
  $('#gm-confirm').classList.remove('hidden');
  $('#gm-exit-no').focus();
});
$('#gm-exit-no').addEventListener('click', closeGameMenu);
$('#gm-exit-yes').addEventListener('click', exitGame);
gameMenu.addEventListener('click', e => { if (e.target === gameMenu) closeGameMenu(); });

$('#rank-toggle').addEventListener('click', () => $('#players-panel').classList.toggle('collapsed'));

/* ---------- Reacciones ---------- */
const reactPanel = $('#react-panel');
const REACT_COOLDOWN = 1300;
let lastReact = 0;

$('.react-emojis').innerHTML = REACTION_EMOJIS.map(e => `<button type="button" data-r="${e}">${e}</button>`).join('');
/** Frases del chat: primero los mensajes personalizados del perfil (si entraste a tu cuenta) y luego las de siempre. */
function renderReactPhrases() {
  const btn = t => `<button type="button" data-r="${esc(t)}">${esc(t)}</button>`;
  const mine = online.profile?.phrases || [];
  $('.react-phrases').innerHTML = (mine.length
    ? `<div class="react-sub">⭐ Mis mensajes</div>${mine.map(btn).join('')}<div class="react-sub">Frases</div>`
    : '') + REACTION_PHRASES.map(btn).join('');
}

function toggleReactPanel(show = reactPanel.classList.contains('hidden')) {
  if (show) renderReactPhrases();
  reactPanel.classList.toggle('hidden', !show);
  $('#btn-react').classList.toggle('on', show);
  $('#btn-react').setAttribute('aria-expanded', String(show));
}

function sendReaction(raw) {
  const text = String(raw).replace(/\s+/g, ' ').trim().slice(0, REACTION_MAX);
  if (!text || screen !== 'game') return;
  if (Date.now() - lastReact < REACT_COOLDOWN) return;
  lastReact = Date.now();
  sfx.unlock();
  if (mode === 'online') {
    if (!online.sendReact(text)) return;
  } else {
    showReaction(localAuthor(), text);    // en local: el jugador humano (el del turno si hay varios)
  }
  toggleReactPanel(false);
  $('#react-input').value = '';
  reactPanel.classList.add('cooldown');
  setTimeout(() => reactPanel.classList.remove('cooldown'), REACT_COOLDOWN);
}

$('#btn-react').addEventListener('click', e => { e.stopPropagation(); toggleReactPanel(); });
reactPanel.addEventListener('click', e => {
  const b = e.target.closest('button[data-r]');
  if (b) sendReaction(b.dataset.r);
});
$('#react-form').addEventListener('submit', e => {
  e.preventDefault();
  sendReaction($('#react-input').value);
});
// cerrar al tocar fuera del panel
document.addEventListener('pointerdown', e => {
  if (!reactPanel.classList.contains('hidden') && !reactPanel.contains(e.target) && e.target !== $('#btn-react')) {
    toggleReactPanel(false);
  }
});

const isEmojiOnly = t => /^(\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|[❓?!¡¿]|\s)+$/u.test(t) && [...t].length <= 6;

/** En una partida local, ¿quién manda el mensaje? El único humano, o el humano al que le toca, o el primero. */
function localAuthor() {
  const humans = presenter.players.filter(p => !p.cpu);
  if (humans.length === 1) return humans[0].index;
  const cur = presenter.players[presenter.current];
  if (cur && !cur.cpu) return cur.index;
  return humans[0]?.index ?? null;
}

/** Muestra un mensaje del chat (de un jugador o de un bot) en el lateral derecho, con su autor (p = índice o null). */
function showReaction(p, text) {
  // los mensajes de los jugadores salen en el lateral derecho (los avisos del juego van al centro)
  const pl = p != null ? presenter.players[p] : null;
  const who = pl ? `<i class="dot" style="background:${pl.color.css}"></i><b>${esc(pl.name)}</b>${pl.cpu ? ' 🤖' : ''}` : '';
  ui.chat(who, text, { emoji: isEmojiOnly(text) });
  sfx.pop();
  ui.log(`💬 ${pl ? `<span style="color:${pl.color.css}">●</span> <b>${esc(pl.name)}</b>: ` : ''}${esc(text)}`);
}

/* ---------- Cámara ---------- */
let follow = false;
function setFollow(v) {
  follow = v;
  $('#btn-follow').classList.toggle('on', follow);
}
$('#btn-follow').addEventListener('click', () => toggleFollow());
/** 🎯 / F: al activar el seguimiento, la cámara vuelve a acercarse a la ficha del turno. */
function toggleFollow() {
  setFollow(!follow);
  if (follow && presenter.focus) flyCamera(presenter.focus.position.clone().setY(0), followOffset());
}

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
  if (e.code === 'Escape') {
    // Esc: primero cierra el historial o el panel de reacciones; si no hay nada abierto, abre/cierra el menú
    if (ui.history.isOpen()) ui.history.hide();
    else if (!reactPanel.classList.contains('hidden')) toggleReactPanel(false);
    else if (gameMenu.classList.contains('hidden')) openGameMenu();
    else closeGameMenu();
    return;
  }
  if (e.code === 'KeyH') { if (ui.history.isOpen()) ui.history.hide(); else openHistory(); return; }
  if (!gameMenu.classList.contains('hidden') || ui.history.isOpen()) return;   // con el menú o el historial abierto no se tira
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); requestAct(); }
  if (e.code === 'KeyF') toggleFollow();
  if (e.code === 'KeyV') resetView();
  if (e.code === 'KeyM') $('#btn-sound').click();
  if (e.code === 'KeyR') toggleReactPanel();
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
  if (!hit) { tooltip.style.opacity = 0; board.peek(null); return; }
  const n = hit.object.userData.n;
  board.peek(n);   // se asoma la escalera o serpiente de esa casilla
  let txt = `Casilla ${n}`;
  if (board.ladders[n]) txt += ` · 🪜 inicio de escalera: sube a ${board.ladders[n].to}`;
  if (board.ladderFrom[n] != null) txt += ` · 🏁 destino de la escalera que viene de ${board.ladderFrom[n]}`;
  if (board.snakes[n]) txt += ` · 🐍 baja a ${board.snakes[n].to}`;
  if (board.pipeSet.has(n)) txt += ' · 🧪 tubo de cristal sorpresa';
  if (board.mysterySet.has(n)) txt += ' · ❓ casilla misteriosa';
  if (board.frogSet.has(n)) txt += ' · 🐸 ranita';
  if (board.spoonSet.has(n)) txt += ' · 🥄 cuchara catapulta';
  if (board.robotSet.has(n)) txt += ' · 🤖 ranita robot (tú eliges el brinco)';
  if (board.cannonSet.has(n)) txt += ' · 💣 cañón';
  if (board.rocketSet.has(n)) txt += ' · 🚀 cohete';
  if (board.hookSet.has(n)) txt += ' · ⛓️ ¡ven aquí!';
  if (board.bowlSet.has(n)) txt += ' · 🎳 casa bolera';
  if (n === board.total - 1) txt += ' · zona final';
  const here = presenter.players.filter(p => p.pos === n).map(p => p.name);
  if (here.length) txt += ` · ${here.join(', ')}`;
  tooltip.textContent = txt;
  tooltip.style.left = Math.min(e.clientX + 14, window.innerWidth - tooltip.offsetWidth - 8) + 'px';
  tooltip.style.top = e.clientY + 14 + 'px';
  tooltip.style.opacity = 1;
});
renderer.domElement.addEventListener('pointerleave', () => { tooltip.style.opacity = 0; board?.peek(null); });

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
  diceView.render();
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
buildBoard(generateLayout(boardSize, boardCounts, boardShape, boardPath));
renderSetupRows();
renderDice();
renderDuelMode();
setSpeed(1);
showScreen(online.pendingJoin ? 'lobby' : 'home');
animate();
$('#loading').classList.add('hidden');
