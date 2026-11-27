import * as THREE from 'three';
import { World } from '../shared/collision';
import { createMap } from '../shared/map';
import { SETTING_LABELS, SETTING_LIMITS, type MatchSettings } from '../shared/match';
import { MAX_PER_TEAM, type LobbyPlayer, type ServerMsg, type Team } from '../shared/protocol';
import { Sfx } from './audio';
import { Game } from './game';
import { Hud } from './hud';
import { Input } from './input';
import { Net } from './net';
import { buildMapScene } from './renderMap';
import { MapView } from './minimap';
import { Paint } from './paint';
import { getTextures } from './textures';
import { ViewModel } from './viewmodel';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const map = createMap();
const world = new World(map.boxes);

// ---- renderer ----
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.autoClear = false; // the view model is drawn in a second pass over the world
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
const { sky } = buildMapScene(scene, map);
// 90 degree horizontal FOV at 4:3 (classic) => ~73.7 vertical; widescreen gets Hor+.
const V_FOV = (2 * Math.atan(Math.tan((90 * Math.PI) / 360) / (4 / 3)) * 180) / Math.PI;
const camera = new THREE.PerspectiveCamera(V_FOV, 1, 1, 20000);
camera.rotation.order = 'YXZ';
const vm = new ViewModel();
const hud = new Hud();
const sfx = new Sfx();
const paint = new Paint(scene);
const minimapEl = $<HTMLCanvasElement>('minimap');
const fullmapEl = $('fullmap');
const mapView = new MapView(map, minimapEl, $<HTMLCanvasElement>('fullmap-canvas'));
// Reflections: the sky texture, pre-filtered, lights every metallic / glossy surface (markers, goggles, wet paint).
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const sky = getTextures().sky;
  sky.mapping = THREE.EquirectangularReflectionMapping;
  const env = pmrem.fromEquirectangular(sky).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.75;
  vm.scene.environment = env;
  vm.scene.environmentIntensity = 0.9;
  pmrem.dispose();
}
function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  vm.setAspect(camera.aspect);
}
window.addEventListener('resize', resize);
resize();

// ---- screens ----
const menu = $('menu'), lobby = $('lobby'), overlay = $('overlay'), debugHud = $('hud'), crosshair = $('crosshair');
const gameHud = $('gamehud');
type Screen = 'menu' | 'lobby' | 'game';
let screen: Screen = 'menu';
function show(s: Screen) {
  screen = s;
  menu.hidden = s !== 'menu';
  lobby.hidden = s !== 'lobby';
  crosshair.hidden = s !== 'game';
  gameHud.hidden = s !== 'game';
  if (s !== 'game') fullmapEl.hidden = true;
  overlay.hidden = s !== 'game' || input.locked;
  if (s !== 'game') debugHud.textContent = '';
}

let noticeTimer = 0;
function notice(msg: string) {
  const el = $('notice');
  el.textContent = msg;
  el.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (el.hidden = true), 4000);
}

// ---- input + settings ----
const input = new Input(renderer.domElement, (locked) => {
  overlay.hidden = screen !== 'game' || locked;
});
overlay.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('.settings, button')) return;
  sfx.unlock(); // audio may only start after a user gesture
  sfx.startAmbient();
  input.requestLock();
});

// Sound volume (0-100), saved in localStorage.
const VOL_KEY = 'defuse-zero.volume';
const volRanges = [...document.querySelectorAll<HTMLInputElement>('.vol-range')];
const volLabels = [...document.querySelectorAll<HTMLElement>('.vol-val')];
function setVolume(percent: number, save: boolean) {
  if (!Number.isFinite(percent)) return;
  const p = Math.min(100, Math.max(0, Math.round(percent)));
  sfx.setVolume(p / 100);
  for (const el of volRanges) el.value = String(p);
  for (const el of volLabels) el.textContent = `${p}%`;
  if (save) {
    try { localStorage.setItem(VOL_KEY, String(p)); } catch { /* storage unavailable */ }
  }
}
let savedVol = NaN;
try { savedVol = parseFloat(localStorage.getItem(VOL_KEY) ?? ''); } catch { /* ignore */ }
setVolume(Number.isFinite(savedVol) ? savedVol : 60, false);
for (const el of volRanges) el.addEventListener('input', () => setVolume(parseFloat(el.value), true));

// Mouse sensitivity (Source scale: 0.022 deg per count * sens), saved in localStorage.
const SENS_KEY = 'defuse-zero.sensitivity';
const sensRanges = [...document.querySelectorAll<HTMLInputElement>('.sens-range')];
const sensNums = [...document.querySelectorAll<HTMLInputElement>('.sens-num')];
function setSensitivity(v: number, save: boolean) {
  if (!Number.isFinite(v)) return;
  input.sensitivity = Math.min(10, Math.max(0.1, v));
  const shown = String(Math.round(input.sensitivity * 100) / 100);
  for (const el of [...sensRanges, ...sensNums]) el.value = shown;
  if (save) {
    try { localStorage.setItem(SENS_KEY, String(input.sensitivity)); } catch { /* storage unavailable */ }
  }
}
let savedSens = NaN;
try { savedSens = parseFloat(localStorage.getItem(SENS_KEY) ?? ''); } catch { /* ignore */ }
setSensitivity(Number.isFinite(savedSens) ? savedSens : input.sensitivity, false);
for (const el of sensRanges) el.addEventListener('input', () => setSensitivity(parseFloat(el.value), true));
for (const el of sensNums) el.addEventListener('change', () => setSensitivity(parseFloat(el.value), true));

// ---- session state ----
let net: Net | null = null;
let game: Game | null = null;
const roster = new Map<number, LobbyPlayer>(); // shared with Game; always updated in place
let hostId = 0;
let showDebug = true;
const nameInput = $<HTMLInputElement>('name');
try { nameInput.value = localStorage.getItem('defuse-zero.name') ?? ''; } catch { /* ignore */ }

function startGame(mode: 'sandbox' | 'mp') {
  game?.dispose();
  paint.clear(); // every match starts with clean walls
  game = new Game({ scene, camera, world, map, input, net: mode === 'mp' ? net : null, roster, hud, sfx, vm, paint, baseFov: V_FOV });
  show('game');
}
function stopGame() {
  game?.dispose();
  game = null;
  sfx.stopAmbient();
  if (document.pointerLockElement) document.exitPointerLock();
}
function leave() {
  net?.close();
  net = null;
  stopGame();
  roster.clear();
  show('menu');
}

// ---- match settings form (the host edits; everyone sees; the server validates) ----
const settingsBox = $('match-settings');
const settingInputs = new Map<keyof MatchSettings, HTMLInputElement>();
function buildSettingsForm() {
  settingsBox.replaceChildren(Object.assign(document.createElement('h4'), { textContent: 'MATCH SETTINGS' }));
  for (const { key, label } of SETTING_LABELS) {
    const row = document.createElement('label');
    const input = document.createElement('input');
    if (key === 'friendlyFire' || key === 'swapSides') {
      input.type = 'checkbox';
    } else {
      const [min, max, step] = SETTING_LIMITS[key];
      Object.assign(input, { type: 'number', min: String(min), max: String(max), step: String(step) });
    }
    input.addEventListener('change', sendSettings);
    settingInputs.set(key, input);
    row.append(Object.assign(document.createElement('span'), { textContent: label }), input);
    settingsBox.append(row);
  }
}
function sendSettings() {
  const out: Record<string, number | boolean> = {};
  for (const [key, input] of settingInputs) out[key] = input.type === 'checkbox' ? input.checked : parseFloat(input.value);
  net?.send({ t: 'settings', settings: out });
}
function showSettings(s: MatchSettings, isHost: boolean) {
  for (const [key, input] of settingInputs) {
    input.disabled = !isHost;
    if (document.activeElement === input) continue; // do not fight the host while they type
    const v = s[key];
    if (input.type === 'checkbox') input.checked = v as boolean;
    else input.value = String(v);
  }
}
buildSettingsForm();

// ---- lobby UI (textContent only: player names are untrusted) ----
function renderLobby(m: Extract<ServerMsg, { t: 'lobby' }>) {
  const me = net?.id ?? 0;
  for (const team of ['T', 'CT'] as Team[]) {
    const list = $(`list-${team}`);
    list.replaceChildren();
    const members = m.players.filter((p) => p.team === team);
    for (const p of members) {
      const li = document.createElement('li');
      if (p.id === me) li.className = 'me';
      const name = document.createElement('span');
      name.textContent = p.name + (p.id === m.hostId ? ' (host)' : '');
      const ping = document.createElement('small');
      ping.textContent = p.ping ? `${p.ping} ms` : '';
      li.append(name, ping);
      list.append(li);
    }
    $(`count-${team}`).textContent = `${members.length}/${MAX_PER_TEAM}`;
    $<HTMLButtonElement>(`join-${team}`).disabled = members.length >= MAX_PER_TEAM || members.some((p) => p.id === me);
  }
  const isHost = m.hostId === me;
  const start = $<HTMLButtonElement>('btn-start');
  start.hidden = !isHost;
  start.disabled = !m.canStart;
  $('lobby-status').textContent = isHost ? m.startReason || 'Ready - start when everyone has picked a team.' : 'Waiting for the host to start...';
  $('invite').textContent = `Others join at ${location.origin}`;
  showSettings(m.settings, isHost);
}

function onServerMsg(m: ServerMsg) {
  switch (m.t) {
    case 'lobby':
      roster.clear();
      for (const p of m.players) roster.set(p.id, p);
      hostId = m.hostId;
      if (m.phase === 'playing') {
        if (!game) startGame('mp');
      } else {
        if (game) stopGame();
        show('lobby');
        renderLobby(m);
      }
      break;
    case 'snap':
      game?.onSnapshot(m);
      break;
    case 'match':
      game?.onMatch(m);
      break;
    case 'shot':
    case 'hit':
    case 'hurt':
    case 'kill':
      game?.onEvent(m);
      break;
    case 'notice':
      notice(m.msg);
      break;
    default:
      break;
  }
}

async function joinLan() {
  const name = nameInput.value.trim();
  try { localStorage.setItem('defuse-zero.name', name); } catch { /* ignore */ }
  $('menu-msg').textContent = 'Connecting...';
  const n = new Net();
  n.onMessage = onServerMsg;
  n.onClose = () => {
    if (net !== n) return;
    leave();
    $('menu-msg').textContent = 'Disconnected from the server.';
  };
  try {
    await n.connect(Net.defaultUrl(), name);
    net = n;
    $('menu-msg').textContent = '';
  } catch (e) {
    $('menu-msg').textContent = (e as Error).message + ' Is the server running (npm run server)?';
  }
}

$('btn-join').addEventListener('click', () => void joinLan());
$('btn-sandbox').addEventListener('click', () => startGame('sandbox'));
$('join-T').addEventListener('click', () => net?.send({ t: 'team', team: 'T' }));
$('join-CT').addEventListener('click', () => net?.send({ t: 'team', team: 'CT' }));
$('btn-start').addEventListener('click', () => net?.send({ t: 'start' }));
$('btn-leave').addEventListener('click', leave);
$('btn-quit').addEventListener('click', leave);
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void joinLan(); });

// ---- main loop ----
let last = performance.now();
function renderFrame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.25);
  last = now;
  if (input.consume('F3')) showDebug = !showDebug;
  renderer.clear();
  // A player who joined mid-round has no body yet: they watch the orbiting map view until the next round.
  if (game && game.ready) {
    game.update(dt);
    debugHud.textContent = showDebug ? game.debugText() + (net ? `\nhost  ${roster.get(hostId)?.name ?? '?'}   players ${roster.size}` : '') : '';
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    const ms = game.mapState();
    if (ms) {
      mapView.drawMini(ms);
      const showFull = input.isDown('Tab'); // hold Tab for the whole map
      fullmapEl.hidden = !showFull;
      if (showFull) mapView.drawFull(ms);
    }
    if (game.ready) {
      renderer.clearDepth();
      renderer.render(vm.scene, vm.camera);
    }
  } else {
    // Idle backdrop behind the menus: slow orbit over the map.
    const t = now / 20000;
    camera.position.set(map.width / 2 + Math.cos(t) * 1500, 900, map.depth / 2 + Math.sin(t) * 1500);
    camera.lookAt(map.width / 2, 0, map.depth / 2);
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
  }
}
function frame(now: number) {
  renderFrame(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Handy for debugging from the console / automated checks (renderFrame lets tests drive a frame by hand).
(window as unknown as Record<string, unknown>).__game = {
  map, world, input, camera, scene, vm, sfx, paint, mapView, renderFrame, get game() { return game; }, get net() { return net; },
};
