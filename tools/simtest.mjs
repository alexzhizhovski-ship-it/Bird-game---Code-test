// Numerical wind-tunnel for the flight model: runs the physics in Node and
// reports the numbers that define how flight feels. Run: node tools/simtest.mjs

import * as THREE from 'three';
import { FlightPhysics } from '../src/eagle/physics.js';
import { Air } from '../src/world/thermals.js';
import { terrainHeight } from '../src/world/heightfield.js';

const DT = 1 / 60;
const stillAir = { velocityAt: (p, out) => out.set(0, 0, 0) };
const neutral = { stickX: 0, stickY: 0, flap: false, tuck: false, flare: false };

function run(phys, input, air, seconds, sample) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    phys.update(DT, input, air);
    if (sample) sample(phys, i * DT);
  }
}

const results = [];
const check = (name, value, lo, hi, unit = '') => {
  const ok = value >= lo && value <= hi;
  results.push({ name, value: +value.toFixed(2), lo, hi, ok, unit });
};

// ---- 1. steady glide: speed and glide ratio ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 3000, 0));
  run(p, neutral, stillAir, 10); // settle
  const a0 = p.pos.y; const x0 = p.pos.clone();
  run(p, neutral, stillAir, 20);
  const sink = (a0 - p.pos.y) / 20;
  const horiz = Math.hypot(p.pos.x - x0.x, p.pos.z - x0.z) / 20;
  check('glide speed', p.V, 12, 22, 'm/s');
  check('glide ratio', horiz / sink, 9, 20, ':1');
  check('sink rate', sink, 0.6, 1.6, 'm/s');
}

// ---- 2. full dive ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 4200, 0));
  run(p, { ...neutral, tuck: true, stickY: 0.4 }, stillAir, 10);
  check('dive top speed', p.V, 55, 90, 'm/s');
}

// ---- 3. zoom climb: dive then pull up, how much altitude back? ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 3500, 0));
  run(p, { ...neutral, tuck: true }, stillAir, 6);
  const low = p.pos.y; const vAfterDive = p.V;
  run(p, { ...neutral, stickY: -1.0 }, stillAir, 5); // pull up (mouse back)
  check('zoom climb regained', p.pos.y - low, 25, 220, 'm');
  if (p.pos.y - low < 0) console.log('   (pull-up sign is wrong!)', vAfterDive);
}

// ---- 4. flapping: can the bird hold/gain altitude, at what cost? ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 2500, 0));
  run(p, neutral, stillAir, 5);
  const a0 = p.pos.y; const s0 = p.stamina;
  run(p, { ...neutral, flap: true, stickY: -0.2 }, stillAir, 10);
  check('flap altitude delta over 10s', p.pos.y - a0, -15, 60, 'm');
  check('stamina cost of 10s flapping', s0 - p.stamina, 0.15, 0.35);
}

// ---- 5. stall recovery ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 2500, 0));
  run(p, { ...neutral, stickY: -1.0 }, stillAir, 6); // haul back until stall
  let minV = 99;
  run(p, neutral, stillAir, 6, (ph) => { minV = Math.min(minV, ph.V); });
  check('stall happened (min V)', minV, 2, 9, 'm/s');
  check('speed recovered after stall', p.V, 10, 30, 'm/s');
}

// ---- 6. turn rate at cruise ----
{
  const p = new FlightPhysics(new THREE.Vector3(0, 2500, 0));
  run(p, neutral, stillAir, 5);
  const y0 = p.yaw;
  run(p, { ...neutral, stickX: 0.8 }, stillAir, 5);
  check('turn rate at ~16 m/s', Math.abs(p.yaw - y0) / 5 * 57.3, 15, 50, 'deg/s');
}

// ---- 7. thermals exist and lift ----
{
  const air = new Air({ add() {}, remove() {} });
  air.setTimeOfDay(0.5); // midday sun
  let found = null;
  outer:
  for (let cj = -12; cj <= 12; cj++) {
    for (let ci = -12; ci <= 12; ci++) {
      const t = air.thermalAt(ci, cj);
      if (t && t.strength > 4) { found = t; break outer; }
    }
  }
  if (!found) {
    results.push({ name: 'strong thermal found near spawn', value: 0, lo: 1, hi: 1, ok: false });
  } else {
    const midAGL = (found.top - found.ground) * 0.5;
    const coreLean = midAGL * 0.85 / found.strength;
    const lift = air.velocityAt(
      new THREE.Vector3(found.x + air.wind.x * coreLean, found.ground + midAGL,
                        found.z + air.wind.z * coreLean),
      new THREE.Vector3()).y;
    check('thermal core lift (midday)', lift, 2, 9, 'm/s');
    // and at night it must die
    air.setTimeOfDay(-0.2);
    const nightLift = air.velocityAt(
      new THREE.Vector3(found.x, found.ground + 500, found.z), new THREE.Vector3()).y;
    check('thermal lift at night', nightLift, -0.5, 0.4, 'm/s');
    air.setTimeOfDay(0.5);
    // climbing a thermal in circles: join the (leaning) column at altitude,
    // as a player following the drifting motes would, then hold a bank
    const enterAGL = 800;
    const lean = enterAGL * 0.85 / found.strength;
    const p = new FlightPhysics(new THREE.Vector3(
      found.x + air.wind.x * lean + 30,
      found.ground + enterAGL,
      found.z + air.wind.z * lean));
    run(p, neutral, stillAir, 4);
    const a0 = p.pos.y;
    run(p, { ...neutral, stickX: 0.62 }, air, 30); // constant bank = circling
    check('30s circling in thermal, altitude gain', p.pos.y - a0, 20, 400, 'm');
  }
}

// ---- 8. spawn perch sanity ----
{
  const h = terrainHeight(-1340, 20);
  check('spawn altitude', h, 2300, 2800, 'm');
  const drop = h - terrainHeight(-1340, -800);
  check('valley drop south of spawn', drop, 300, 2000, 'm');
}

// ---- report ----
let fails = 0;
for (const r of results) {
  const flag = r.ok ? ' ok ' : 'FAIL';
  if (!r.ok) fails++;
  console.log(`[${flag}] ${r.name}: ${r.value}${r.unit} (want ${r.lo}..${r.hi})`);
}
console.log(fails === 0 ? '\nAll flight checks passed.' : `\n${fails} CHECKS FAILED`);
process.exitCode = fails ? 1 : 0;
