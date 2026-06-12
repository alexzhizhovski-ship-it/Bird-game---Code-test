// AQUILA — an alpine migration.
// Orchestration: renderer, lights, world, eagle, state machine, loop.

import * as THREE from 'three';
import { terrainHeight, terrainSlope } from './world/heightfield.js';
import { Terrain, makeLake } from './world/terrain.js';
import { Sky } from './world/sky.js';
import { Air } from './world/thermals.js';
import { EagleModel } from './eagle/model.js';
import { FlightPhysics, Input } from './eagle/physics.js';
import { CameraRig } from './eagle/camera.js';
import { PostPipeline } from './render/post.js';
import { Soundscape } from './audio.js';

// ---------------------------------------------------------------------------
// URL params (debug / screenshot harness)
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const SHOT_MODE = params.has('shot');
const START_TIME = parseFloat(params.get('t') || '9.25');     // game hours
const TIME_SCALE = parseFloat(params.get('ts') || '45');      // game s per real s
const START_CAM = params.get('cam') || 'fp';

// ---------------------------------------------------------------------------
// Renderer & scene
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(SHOT_MODE ? 1 : Math.min(window.devicePixelRatio, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NoToneMapping; // we tonemap in the final pass
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xbccbdb, 0.00007);

const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.12, 56000);
camera.position.set(0, 2600, 0);

// shared uniforms that several shaders subscribe to
const env = {
  sunDirUniform: { value: new THREE.Vector3(0, 1, 0) },
  timeUniform: { value: 0 },
  skyZenithUniform: { value: new THREE.Color(0x4a7ec0) },
  skyHorizonUniform: { value: new THREE.Color(0xbccbdb) },
  terrainShaders: [],
};

// ---------------------------------------------------------------------------
// Lights
// ---------------------------------------------------------------------------
const sunLight = new THREE.DirectionalLight(0xfff2e0, 3.0);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.left = -420;
sunLight.shadow.camera.right = 420;
sunLight.shadow.camera.top = 420;
sunLight.shadow.camera.bottom = -420;
sunLight.shadow.camera.near = 1;
sunLight.shadow.camera.far = 4200;
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 1.5;
scene.add(sunLight);
scene.add(sunLight.target);

const moonLight = new THREE.DirectionalLight(0xa8bce0, 0);
scene.add(moonLight);
scene.add(moonLight.target);

const hemi = new THREE.HemisphereLight(0x6688bb, 0x3a3528, 0.7);
scene.add(hemi);

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
const terrain = new Terrain(scene, env);
const sky = new Sky(scene, env);
const air = new Air(scene);
const lake = makeLake(env);
scene.add(lake.mesh);

// ---------------------------------------------------------------------------
// Eagle
// ---------------------------------------------------------------------------
const SPAWN_X = -1340, SPAWN_Z = 20;
const spawnY = terrainHeight(SPAWN_X, SPAWN_Z) + 0.45;
const SPAWN = new THREE.Vector3(SPAWN_X, spawnY, SPAWN_Z);

const eagle = new EagleModel();
scene.add(eagle.group);
const physics = new FlightPhysics(SPAWN);
const input = new Input(renderer.domElement);
const rig = new CameraRig(camera);
rig.mode = START_CAM === 'tp' ? 'tp' : 'fp';
const post = new PostPipeline(renderer);
const sound = new Soundscape();

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------
const overlay = document.getElementById('overlay');
const beginBtn = document.getElementById('begin');
const loadingEl = document.getElementById('loading');
const whisperEl = document.getElementById('whisper');
const telemetryEl = document.getElementById('telemetry');
const fadeEl = document.getElementById('fade');
const tAlt = document.getElementById('t-alt');
const tSpd = document.getElementById('t-spd');
const tVar = document.getElementById('t-var');
const tSta = document.getElementById('t-sta');

let hudVisible = false;
let whisperTimer = 0;
function whisper(text, dur = 5.5) {
  whisperEl.textContent = text;
  whisperEl.classList.add('show');
  whisperTimer = dur;
}

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------
const GOAL_Z = -21500;
let state = 'loading'; // loading | menu | perched | flying | crash | paused
let prevState = 'perched';
let gameTime = START_TIME; // hours
let crashTimer = 0;
let whiteout = 0;
let lastPerch = SPAWN.clone();
let lastPerchYaw = 0;
let perchLookYaw = 0, perchLookPitch = 0;
let perchPose = 0;
let goalReached = false;
const hints = { flight: false, thermal: false, lowSta: false, night: false };
let thermalContact = 0;

eagle.setFirstPerson(rig.mode === 'fp');

input.onToggleCamera = () => {
  const m = rig.toggle();
  eagle.setFirstPerson(m === 'fp');
};
input.onToggleHud = () => {
  hudVisible = !hudVisible;
  telemetryEl.style.display = hudVisible ? 'block' : 'none';
};
input.onAction = () => {
  if (state === 'perched' && physics.stamina > 0.2) takeOff();
};

function takeOff() {
  const fwd = physics.forward(new THREE.Vector3());
  physics.resetAt(physics.pos.clone().addScaledVector(fwd, 1.2).add(new THREE.Vector3(0, 0.6, 0)), physics.yaw);
  physics.V = 11;
  physics.stamina = Math.max(physics.stamina, 0.3);
  state = 'flying';
  sound.cry();
  if (!hints.flight) {
    hints.flight = true;
    whisper('Lead with the mouse. Hold SPACE to beat your wings — it costs strength.', 7);
  }
}

function crash() {
  state = 'crash';
  crashTimer = 0;
  rig.shake = 0.4;
}

function respawn() {
  physics.resetAt(lastPerch.clone(), lastPerchYaw);
  physics.V = 0;
  physics.stamina = Math.max(physics.stamina * 0.7, 0.45);
  state = 'perched';
  perchLookYaw = physics.yaw; perchLookPitch = 0;
  whisper('The mountain forgives — once. Take a breath.', 5);
}

function tryLand() {
  const ground = terrainHeight(physics.pos.x, physics.pos.z);
  if (physics.pos.y > ground + 0.45) return false;
  const slope = terrainSlope(physics.pos.x, physics.pos.z, 8);
  const speed = physics.vel.length();
  if (speed < 13 && slope < 0.5) {
    physics.pos.y = ground + 0.45;
    state = 'perched';
    lastPerch.copy(physics.pos);
    lastPerchYaw = physics.yaw;
    perchLookYaw = physics.yaw; perchLookPitch = 0;
    physics.V = 0;
    whisper('Rest. Strength returns to a still wing. SPACE to fly.', 6);
  } else {
    physics.pos.y = ground + 0.45;
    crash();
  }
  return true;
}

// ---------------------------------------------------------------------------
// Boot / menu flow
// ---------------------------------------------------------------------------
function showMenu() {
  state = 'menu';
  overlay.classList.remove('hidden');
  loadingEl.style.display = 'none';
  beginBtn.style.display = 'inline-block';
}

beginBtn.addEventListener('click', () => {
  sound.start();
  overlay.classList.add('hidden');
  input.requestLock();
  if (state === 'menu') {
    state = prevState;
    if (state === 'loading') state = 'perched';
  }
});

document.addEventListener('pointerlockchange', () => {
  if (SHOT_MODE) return;
  if (document.pointerLockElement !== renderer.domElement && state !== 'loading' && state !== 'menu') {
    prevState = state;
    state = 'menu';
    overlay.classList.remove('hidden');
    loadingEl.style.display = 'none';
    beginBtn.style.display = 'inline-block';
    beginBtn.textContent = 'RETURN TO THE SKY';
  }
});

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  const pr = renderer.getPixelRatio();
  post.setSize(Math.floor(innerWidth * pr), Math.floor(innerHeight * pr));
});

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let elapsed = 0;
let frames = 0;
let framesSinceLoad = 0;
const _air = new THREE.Vector3();
const _v3 = new THREE.Vector3();

function tick() {
  requestAnimationFrame(tick);
  let dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  frames++;
  env.timeUniform.value = elapsed;

  // ---------- loading ----------
  if (state === 'loading') {
    terrain.update(SPAWN, 10);
    if (terrain.pending === 0 && frames > 20) {
      if (SHOT_MODE) {
        state = 'perched';
        if (params.get('fly') === '1') takeOff();
        overlay.style.display = 'none';
      } else {
        showMenu();
        prevState = 'perched';
      }
    }
  } else {
    terrain.update(physics.pos, 1);
  }

  const paused = state === 'menu' || state === 'loading' || !!window.__freezeCam;

  // ---------- simulation ----------
  if (!paused) {
    gameTime += (dt * TIME_SCALE) / 3600;
    if (gameTime >= 24) gameTime -= 24;

    if (state === 'flying') {
      input.update(dt);
      physics.update(dt, input, air);
      if (!tryLand()) {
        // hints & events
        if (!hints.thermal && physics.airVel.y > 1.6) {
          thermalContact += dt;
          if (thermalContact > 1.2) {
            hints.thermal = true;
            whisper('Rising air. Circle inside it and the mountain will lift you.', 7);
          }
        }
        if (!hints.lowSta && physics.stamina < 0.28) {
          hints.lowSta = true;
          whisper('Your strength fades. Find rising air, or a ledge to rest on.', 7);
        }
        if (!goalReached && physics.pos.z < GOAL_Z) {
          goalReached = true;
          sound.cry();
          whisper('The pass. Beyond it — the south, and the rest of your life. The migration continues…', 12);
        }
      }
      // low-altitude rush shake
      const agl = physics.pos.y - terrainHeight(physics.pos.x, physics.pos.z);
      if (agl < 40 && physics.V > 28) rig.shake = Math.max(rig.shake, 0.02);
    } else if (state === 'perched') {
      // recover, look around
      physics.stamina = Math.min(1, physics.stamina + dt * 0.11);
      input.update(dt);
      perchLookYaw += -input.stickX * dt * 1.6;
      perchLookPitch = THREE.MathUtils.clamp(perchLookPitch - input.stickY * dt * 1.2, -0.7, 0.5);
      physics.yaw = perchLookYaw;
      physics.pitch = perchLookPitch * 0.3;
      physics.bank *= 1 - Math.min(1, 3 * dt);
      physics.V = 0;
      physics.vel.set(0, 0, 0);
      physics.airVel.set(0, 0, 0);
    } else if (state === 'crash') {
      crashTimer += dt;
      whiteout = Math.min(1, crashTimer * 2.5);
      if (crashTimer > 1.4) {
        respawn();
      }
    }
    if (state !== 'crash') whiteout = Math.max(0, whiteout - dt * 1.2);

    // whisper fade
    if (whisperTimer > 0) {
      whisperTimer -= dt;
      if (whisperTimer <= 0) whisperEl.classList.remove('show');
    }
  }

  // ---------- world updates ----------
  sky.update(gameTime, camera.position);
  air.setTimeOfDay(sky.sunElev);
  air.updateMarkers(physics.pos, elapsed);

  // lights follow the sun
  const dayI = THREE.MathUtils.clamp(sky.sunElev * 5, 0, 1);
  sunLight.intensity = 2.7 * dayI;
  sunLight.color.copy(sky.sunColor);
  sunLight.position.copy(physics.pos).addScaledVector(sky.sunDir, 2600);
  sunLight.target.position.copy(physics.pos);
  moonLight.intensity = 0.14 * sky.nightF;
  moonLight.position.copy(physics.pos).addScaledVector(sky.moonDir, 2600);
  moonLight.target.position.copy(physics.pos);
  hemi.color.copy(sky.zenithColor).lerp(new THREE.Color(0x223044), sky.nightF * 0.85);
  hemi.groundColor.set(0x3a3528).lerp(new THREE.Color(0x0a0c10), sky.nightF * 0.9);
  hemi.intensity = 0.55 * dayI + 0.12;
  scene.fog.color.copy(sky.horizonColor);
  env.skyZenithUniform.value.copy(sky.zenithColor);
  env.skyHorizonUniform.value.copy(sky.horizonColor);
  lake.mat.uniforms.fogColor.value.copy(sky.horizonColor);
  lake.mat.uniforms.fogDensity.value = scene.fog.density;
  sky.uniforms.uGoalGlow.value = goalReached ? 0 :
    0.35 + 0.65 * THREE.MathUtils.clamp(1 - (physics.pos.z - GOAL_Z) / 20000, 0, 1);

  // ---------- eagle pose & camera ----------
  eagle.group.position.copy(physics.pos);
  eagle.group.quaternion.copy(physics.orientation());
  // sit upright on a perch
  perchPose += ((state === 'perched' ? 1 : 0) - perchPose) * Math.min(1, 4 * dt);
  if (perchPose > 0.01) eagle.group.rotateX(0.55 * perchPose);
  eagle.update({
    dt,
    flapping: physics.flapping,
    flapPower: 1,
    fold: physics.tuck,
    flare: physics.flare,
    bank: physics.bank,
    aoa: physics.pitch,
    speed: physics.V,
    perch: state === 'perched' ? 1 : 0,
  }, elapsed);
  eagle.flapPhase = physics.flapPhase; // keep wings locked to physics stroke
  if (!window.__freezeCam) rig.update(dt, physics, eagle, elapsed);

  // ---------- audio ----------
  const heartbeat = THREE.MathUtils.clamp((0.25 - physics.stamina) / 0.25, 0, 1);
  sound.update(dt, {
    speed: physics.V,
    flapping: physics.flapping,
    flapPhase: physics.flapPhase,
    airLift: physics.airVel.y,
    heartbeat: state === 'flying' ? heartbeat : 0,
    perched: state === 'perched',
  });

  // ---------- telemetry ----------
  if (hudVisible && frames % 8 === 0) {
    tAlt.textContent = physics.pos.y.toFixed(0);
    tSpd.textContent = (physics.V * 3.6).toFixed(0);
    tVar.textContent = (physics.climbRate >= 0 ? '+' : '') + physics.climbRate.toFixed(1);
    tSta.style.width = (physics.stamina * 100).toFixed(0) + '%';
  }

  // ---------- render ----------
  const diveN = THREE.MathUtils.clamp((physics.V - 38) / 38, 0, 1);
  post.render(scene, camera, sky.sunDir, {
    speedBlur: THREE.MathUtils.clamp((physics.V - 30) / 45, 0, 1) * 0.9,
    aberration: diveN,
    heartbeat: state === 'flying' ? heartbeat * (0.55 + 0.45 * Math.sin(elapsed * 7)) : 0,
    whiteout,
    exposure: 1.12 + sky.nightF * 0.5,
    time: elapsed,
  });

  if (state !== 'loading') framesSinceLoad++;
  if (SHOT_MODE && framesSinceLoad === 30) window.__shotReady = true;
}

if (SHOT_MODE) {
  window.__debug = {
    scene, camera, eagle, physics, rig, input, THREE,
    actions: { takeOff },
    state: () => state,
  };
}

tick();
