// The invisible half of the game: moving air.
//  - Thermals: columns of rising air rooted on sun-warmed slopes, strongest
//    midday, dead at night. Deterministically placed from the world seed.
//  - Ridge lift: wind deflected upward on windward slopes, near the ground.
//  - A steady autumn gradient wind.
// Visualised by faint columns of drifting motes (dust, seeds, insects).

import * as THREE from 'three';
import { terrainHeight, terrainNormal, CLOUDBASE } from './heightfield.js';

const CELL = 1500;          // one potential thermal per cell
const WIND = new THREE.Vector3(1.7, 0, 1.2); // light NW-ish wind (blows toward +x,+z)

function hash2(i, j) {
  let h = Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Deterministic thermal for a grid cell, or null.
function thermalForCell(ci, cj) {
  const r = hash2(ci * 3 + 11, cj * 7 + 5);
  if (r > 0.62) return null; // not every cell has one
  const x = (ci + 0.15 + 0.7 * hash2(ci * 13, cj * 17)) * CELL;
  const z = (cj + 0.15 + 0.7 * hash2(ci * 19, cj * 23)) * CELL;
  const h = terrainHeight(x, z);
  if (h > 2900) return null; // no triggering above the high snowfields
  const n = terrainNormal(x, z, 30);
  // south-facing slopes (normal pointing -z) heat best in autumn
  const aspect = THREE.MathUtils.clamp(-n[2] * 2.2 + 0.35, 0, 1);
  const strength = (3.0 + 5.0 * hash2(ci * 29, cj * 31)) * (0.45 + 0.55 * aspect);
  if (strength < 2.2) return null;
  return {
    x, z,
    ground: h,
    top: Math.min(CLOUDBASE, h + 1700 + 1600 * hash2(ci * 37, cj * 41)),
    radius: 170 + 220 * hash2(ci * 43, cj * 47),
    strength,
  };
}

export class Air {
  constructor(scene) {
    this.scene = scene;
    this.dayFactor = 1;      // sun heating, 0 at night
    this.cache = new Map();  // cell key -> thermal | null
    this.markers = new Map();// thermal -> particle Points
    this.wind = WIND.clone();
    this._n = [0, 1, 0];
    this.markerMat = null;
  }

  thermalAt(ci, cj) {
    const k = ci + ',' + cj;
    let t = this.cache.get(k);
    if (t === undefined) {
      t = thermalForCell(ci, cj);
      this.cache.set(k, t);
      if (this.cache.size > 4000) this.cache.clear();
    }
    return t;
  }

  // Sum of all air movement at a point. Returns THREE.Vector3 (reused!).
  velocityAt(pos, out) {
    out.copy(this.wind);

    // --- thermals (check 3x3 cells around the point) ---
    const ci = Math.floor(pos.x / CELL), cj = Math.floor(pos.z / CELL);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const t = this.thermalAt(ci + di, cj + dj);
        if (!t) continue;
        // thermals lean downwind with altitude at ~wind/climb-rate, so a bird
        // drifting with the wind stays in the rising column (as in real life)
        const lean = (pos.y - t.ground) * (0.85 / t.strength);
        const dx = pos.x - (t.x + this.wind.x * lean);
        const dz = pos.z - (t.z + this.wind.z * lean);
        const d2 = dx * dx + dz * dz;
        const r2 = t.radius * t.radius;
        if (d2 > r2 * 6) continue;
        const radial = Math.exp(-d2 / r2);
        // vertical profile: ramps up off the ground, dies at the top
        const a = (pos.y - t.ground) / (t.top - t.ground);
        if (a < -0.05 || a > 1.1) continue;
        const prof = Math.sin(Math.PI * THREE.MathUtils.clamp(a, 0, 1) * 0.92 + 0.08);
        let w = t.strength * radial * prof * this.dayFactor;
        // sink ring around the core
        w -= t.strength * 0.10 * Math.exp(-d2 / (r2 * 5.5)) * (1 - radial) * this.dayFactor;
        out.y += w;
      }
    }

    // --- ridge lift: wind forced up windward slopes, within ~300m AGL ---
    const ground = terrainHeight(pos.x, pos.z);
    const agl = pos.y - ground;
    if (agl < 320 && agl > -10) {
      const n = terrainNormal(pos.x, pos.z, 25);
      // upslope component of the wind
      const into = -(this.wind.x * n[0] + this.wind.z * n[2]);
      if (into > 0) {
        const slope = 1 - n[1];
        out.y += into * slope * 3.2 * (1 - agl / 320);
      }
    }
    return out;
  }

  // climb-rate the air gives at a pos (for audio/FX), cheap re-use
  liftAt(pos, tmp) { return this.velocityAt(pos, tmp).y; }

  setTimeOfDay(sunElev) {
    // thermals build mid-morning, die after sunset
    this.dayFactor = THREE.MathUtils.clamp(sunElev * 3.2, 0, 1);
  }

  // ------ visual markers: drifting motes inside nearby thermals ------
  updateMarkers(center, time) {
    const ci = Math.floor(center.x / CELL), cj = Math.floor(center.z / CELL);
    const want = new Set();
    for (let dj = -2; dj <= 2; dj++) {
      for (let di = -2; di <= 2; di++) {
        const t = this.thermalAt(ci + di, cj + dj);
        if (!t) continue;
        want.add(t);
        if (!this.markers.has(t)) this.markers.set(t, this._makeMarker(t));
      }
    }
    for (const [t, pts] of this.markers) {
      if (!want.has(t)) {
        this.scene.remove(pts);
        pts.geometry.dispose();
        this.markers.delete(t);
      } else {
        pts.material.uniforms.uTime.value = time;
        pts.material.uniforms.uDay.value = this.dayFactor;
      }
    }
  }

  _makeMarker(t) {
    const N = 110;
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = t.x; pos[i * 3 + 1] = t.ground; pos[i * 3 + 2] = t.z;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(t.x, (t.ground + t.top) / 2, t.z),
      (t.top - t.ground) / 2 + t.radius * 3
    );
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uDay: { value: 1 },
        uGround: { value: t.ground },
        uTop: { value: t.top },
        uRadius: { value: t.radius },
        uLean: { value: 0.85 / t.strength },
        uWind: { value: new THREE.Vector2(this.wind.x, this.wind.z) },
      },
      vertexShader: `
        attribute float aSeed;
        uniform float uTime, uGround, uTop, uRadius, uDay, uLean;
        uniform vec2 uWind;
        varying float vA;
        void main() {
          float h = uTop - uGround;
          float cycle = h / 14.0; // seconds to ride up
          float ph = fract(aSeed + uTime / cycle);
          float y = uGround + ph * h;
          float ang = aSeed * 80.0 + uTime * (0.55 + aSeed * 0.4);
          float r = uRadius * (0.18 + 0.55 * fract(aSeed * 7.31));
          float lean = (y - uGround) * uLean;
          vec3 p = vec3(position.x + cos(ang) * r + uWind.x * lean,
                        y,
                        position.z + sin(ang) * r + uWind.y * lean);
          vA = (1.0 - abs(ph * 2.0 - 1.0)) * uDay;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(900.0 / -mv.z, 0.7, 4.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying float vA;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = smoothstep(0.5, 0.1, length(c));
          gl_FragColor = vec4(0.92, 0.88, 0.78, d * vA * 0.30);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = true;
    this.scene.add(pts);
    return pts;
  }
}
