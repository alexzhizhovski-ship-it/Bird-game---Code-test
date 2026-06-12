// Chunked LOD terrain. Chunks are square grids of the shared heightfield with
// vertical skirts (cheap crack hiding between LOD levels). Shading is done
// procedurally in the fragment shader: snow, rock strata, scree, autumn
// meadow and forest are mixed by altitude, slope and noise.

import * as THREE from 'three';
import { terrainHeight, SNOWLINE, TREELINE } from './heightfield.js';
import { buildTreesForChunk } from './trees.js';

export const CHUNK = 1600;            // meters
const RINGS = 8;                      // view radius in chunks (~12.8 km)
const SKIRT = 60;

function lodForRing(ring) {
  if (ring <= 1) return 0;
  if (ring <= 3) return 1;
  if (ring <= 5) return 2;
  return 3;
}
const LOD_RES = [72, 36, 18, 9];

// ---------------------------------------------------------------------------
// Terrain material — MeshStandardMaterial with injected world-space splatting.
// ---------------------------------------------------------------------------

export function makeTerrainMaterial(env) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowline = { value: SNOWLINE };
    shader.uniforms.uTreeline = { value: TREELINE };
    shader.uniforms.uSunDir = env.sunDirUniform;
    env.terrainShaders.push(shader);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos;
        varying vec3 vWNormal;`)
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWNormal = normalize(mat3(modelMatrix) * objectNormal);`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos;
        varying vec3 vWNormal;
        uniform float uSnowline;
        uniform float uTreeline;
        uniform vec3 uSunDir;

        float thash(vec2 p) {
          p = fract(p * vec2(234.34, 435.345));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }
        float tnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = thash(i), b = thash(i + vec2(1, 0));
          float c = thash(i + vec2(0, 1)), d = thash(i + vec2(1, 1));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float tfbm(vec2 p) {
          float s = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { s += a * tnoise(p); p *= 2.13; a *= 0.5; }
          return s;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        vec3 P = vWPos;
        vec3 N = normalize(vWNormal);
        float slope = 1.0 - N.y;                  // 0 flat .. 1 cliff
        float h = P.y;
        float dist = length(P - cameraPosition);

        // --- noise fields ---
        float n1 = tfbm(P.xz * 0.004);            // medium variation
        float n2 = tfbm(P.xz * 0.045);            // fine grain
        float n3 = tfbm(P.xz * 0.0008);           // broad patches
        float strata = tnoise(vec2(P.y * 0.045, (P.x + P.z) * 0.002));

        // --- base palettes (autumn) ---
        vec3 rockA   = vec3(0.286, 0.263, 0.247);
        vec3 rockB   = vec3(0.412, 0.388, 0.353);
        vec3 scree   = vec3(0.490, 0.467, 0.427);
        vec3 meadow  = vec3(0.353, 0.345, 0.196); // dried autumn grass
        vec3 meadow2 = vec3(0.475, 0.420, 0.235);
        vec3 spruce  = vec3(0.075, 0.137, 0.090);
        vec3 larch   = vec3(0.560, 0.392, 0.110); // golden larch
        vec3 snow    = vec3(0.760, 0.790, 0.845);
        vec3 ice     = vec3(0.620, 0.760, 0.820);

        vec3 rock = mix(rockA, rockB, strata) * (0.82 + 0.36 * n2);

        // --- ground cover by altitude ---
        vec3 grass = mix(meadow, meadow2, n1) * (0.85 + 0.3 * n2);
        float forestMask = smoothstep(uTreeline, uTreeline - 350.0, h)
                         * smoothstep(450.0, 700.0, h)
                         * smoothstep(0.62, 0.30, slope)
                         * smoothstep(0.38, 0.62, tfbm(P.xz * 0.0009 + vec2(71.3, -22.8)));
        vec3 forest = mix(spruce, larch, smoothstep(0.35, 0.65, tfbm(P.xz * 0.0016)))
                    * (0.75 + 0.5 * n2);
        vec3 cover = mix(grass, forest, forestMask);

        // --- assemble by slope ---
        float rocky = smoothstep(0.32, 0.55, slope + (n1 - 0.5) * 0.22);
        vec3 col = mix(cover, rock, rocky);
        float screeM = smoothstep(0.20, 0.34, slope) * (1.0 - rocky)
                     * smoothstep(uTreeline - 200.0, uTreeline + 300.0, h);
        col = mix(col, scree, screeM * 0.7);

        // --- snow: altitude + flatness + jitter, less on cliffs ---
        float snowLine = uSnowline + (n3 - 0.5) * 420.0 - slope * 900.0;
        float snowM = smoothstep(snowLine, snowLine + 240.0, h);
        // wind-scoured patches
        snowM *= 0.75 + 0.25 * smoothstep(0.3, 0.7, n1);
        col = mix(col, snow * (0.92 + 0.12 * n2), snowM);
        // glacier blue in high flat bowls
        float glacier = snowM * smoothstep(0.10, 0.04, slope) * smoothstep(2700.0, 3100.0, h);
        col = mix(col, ice, glacier * 0.55);

        // --- valley ambient occlusion: low ground sits in its own shadow ---
        float vao = mix(0.62, 1.0, smoothstep(500.0, 2100.0, h));
        col *= vao;

        // --- micro detail up close (fades with distance) ---
        float detailFade = smoothstep(2200.0, 300.0, dist);
        col *= 1.0 + (n2 - 0.5) * 0.35 * detailFade;

        diffuseColor.rgb = col;
      }`);

    // Height-aware fog: thicker haze pooled low in the valleys.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
        float fogDist = length(vWPos - cameraPosition);
        float hf = mix(1.35, 0.55, smoothstep(700.0, 2600.0, vWPos.y));
        float fogF = 1.0 - exp(-fogDensity * fogDensity * fogDist * fogDist * hf);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(fogF, 0.0, 1.0));
      #endif`
    );
  };
  // distinct program key so three doesn't share with stock standard material
  mat.customProgramCacheKey = () => 'aquila-terrain';
  return mat;
}

// ---------------------------------------------------------------------------
// Chunk geometry
// ---------------------------------------------------------------------------

function buildChunkGeometry(ci, cj, lod) {
  const res = LOD_RES[lod];
  const step = CHUNK / res;
  const x0 = ci * CHUNK, z0 = cj * CHUNK;

  // height grid with 1-cell margin for normals
  const g = res + 3;
  const hg = new Float32Array(g * g);
  for (let j = 0; j < g; j++) {
    for (let i = 0; i < g; i++) {
      hg[j * g + i] = terrainHeight(x0 + (i - 1) * step, z0 + (j - 1) * step);
    }
  }

  // res+3 vertices per side: inner grid + skirt ring
  const side = res + 3;
  const positions = new Float32Array(side * side * 3);
  const normals = new Float32Array(side * side * 3);
  let p = 0;
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const ii = Math.min(Math.max(i - 1, 0), res); // clamp to chunk edge
      const jj = Math.min(Math.max(j - 1, 0), res);
      const isSkirt = (i === 0 || j === 0 || i === side - 1 || j === side - 1);
      const x = x0 + ii * step, z = z0 + jj * step;
      const h = hg[(jj + 1) * g + (ii + 1)];
      positions[p] = x;
      positions[p + 1] = isSkirt ? h - SKIRT - lod * 40 : h;
      positions[p + 2] = z;
      // central differences on the height grid (margin makes edges seamless)
      const hL = hg[(jj + 1) * g + ii], hR = hg[(jj + 1) * g + (ii + 2)];
      const hD = hg[jj * g + (ii + 1)], hU = hg[(jj + 2) * g + (ii + 1)];
      let nx = (hL - hR) / (2 * step), nz = (hD - hU) / (2 * step);
      const inv = 1 / Math.hypot(nx, 1, nz);
      normals[p] = nx * inv; normals[p + 1] = inv; normals[p + 2] = nz * inv;
      p += 3;
    }
  }

  const quads = side - 1;
  const index = new Uint32Array(quads * quads * 6);
  let q = 0;
  for (let j = 0; j < quads; j++) {
    for (let i = 0; i < quads; i++) {
      const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
      index[q++] = a; index[q++] = c; index[q++] = b;
      index[q++] = b; index[q++] = c; index[q++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(x0 + CHUNK / 2, 1800, z0 + CHUNK / 2),
    CHUNK * 0.75 + 2200
  );
  return geo;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export class Terrain {
  constructor(scene, env) {
    this.scene = scene;
    this.env = env;
    this.material = makeTerrainMaterial(env);
    this.chunks = new Map();   // key -> { mesh, trees, lod }
    this.queue = [];
    this.lastCi = Infinity;
    this.lastCj = Infinity;
  }

  key(i, j, lod) { return i + ',' + j + ':' + lod; }

  update(center, budget = 1) {
    const ci = Math.floor(center.x / CHUNK);
    const cj = Math.floor(center.z / CHUNK);

    if (ci !== this.lastCi || cj !== this.lastCj) {
      this.lastCi = ci; this.lastCj = cj;
      const want = new Map();
      for (let dj = -RINGS; dj <= RINGS; dj++) {
        for (let di = -RINGS; di <= RINGS; di++) {
          const ring = Math.max(Math.abs(di), Math.abs(dj));
          if (ring > RINGS) continue;
          const lod = lodForRing(ring);
          want.set(this.key(ci + di, cj + dj, lod), { i: ci + di, j: cj + dj, lod, ring });
        }
      }
      // drop chunks we no longer want
      for (const [k, c] of this.chunks) {
        if (!want.has(k)) {
          this.scene.remove(c.mesh);
          c.mesh.geometry.dispose();
          if (c.trees) { this.scene.remove(c.trees); c.trees.geometry.dispose(); }
          this.chunks.delete(k);
        }
      }
      // queue missing, near first
      this.queue = [];
      for (const [k, w] of want) if (!this.chunks.has(k)) this.queue.push({ k, ...w });
      this.queue.sort((a, b) => a.ring - b.ring);
    }

    for (let n = 0; n < budget && this.queue.length; n++) {
      const job = this.queue.shift();
      if (this.chunks.has(job.k)) continue;
      const geo = buildChunkGeometry(job.i, job.j, job.lod);
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      this.scene.add(mesh);
      let trees = null;
      if (job.lod <= 1) {
        trees = buildTreesForChunk(job.i, job.j, job.lod, CHUNK);
        if (trees) this.scene.add(trees);
      }
      this.chunks.set(job.k, { mesh, trees, lod: job.lod });
    }
  }

  get pending() { return this.queue.length; }
}

// ---------------------------------------------------------------------------
// One authored glacial lake in the southern trench.
// ---------------------------------------------------------------------------

export const LAKE = { x: 2600, z: -5200, y: 642, r: 950 };

export function makeLake(env) {
  const geo = new THREE.CircleGeometry(LAKE.r, 48);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: env.sunDirUniform,
      uTime: env.timeUniform,
      uSkyZenith: env.skyZenithUniform,
      uSkyHorizon: env.skyHorizonUniform,
      fogColor: { value: new THREE.Color() },
      fogDensity: { value: 0.0001 },
    },
    vertexShader: `
      varying vec3 vWPos;
      void main() {
        vWPos = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vWPos;
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 fogColor;
      uniform float fogDensity;
      void main() {
        vec3 V = normalize(cameraPosition - vWPos);
        // small ripple normal
        float r1 = sin(vWPos.x * 0.08 + uTime * 1.1) * sin(vWPos.z * 0.07 - uTime * 0.9);
        vec3 N = normalize(vec3(r1 * 0.025, 1.0, r1 * 0.02));
        float fres = pow(1.0 - max(dot(V, N), 0.0), 3.0);
        vec3 deep = vec3(0.035, 0.11, 0.10);            // glacial green
        vec3 skyRef = mix(uSkyHorizon, uSkyZenith, 0.5);
        vec3 col = mix(deep, skyRef, 0.25 + 0.65 * fres);
        // sun glint
        vec3 R = reflect(-V, N);
        float glint = pow(max(dot(R, uSunDir), 0.0), 600.0) * 18.0 * smoothstep(0.0, 0.1, uSunDir.y);
        col += vec3(1.0, 0.9, 0.7) * glint;
        float d = length(vWPos - cameraPosition);
        float f = 1.0 - exp(-fogDensity * fogDensity * d * d * 1.65);
        col = mix(col, fogColor, clamp(f, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(LAKE.x, LAKE.y, LAKE.z);
  return { mesh, mat };
}
