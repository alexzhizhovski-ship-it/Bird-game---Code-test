// Instanced conifer forest. Low-poly firs (three stacked cones + trunk) with
// per-instance color: dark spruce and autumn-gold larch. Only spawned on the
// two nearest LOD rings — beyond that the forest lives in the terrain shader.

import * as THREE from 'three';
import { terrainHeight, terrainSlope, forestDensity, larchMix } from './heightfield.js';

let treeGeo = null;
let treeMat = null;

function getTreeGeometry() {
  if (treeGeo) return treeGeo;
  const parts = [];

  const cone = (rTop, rBot, h, y, segs = 6) => {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, segs, 1, false);
    g.translate(0, y, 0);
    return g;
  };
  parts.push(cone(0.0, 2.6, 5.5, 11.0));
  parts.push(cone(0.0, 3.4, 6.0, 7.4));
  parts.push(cone(0.0, 4.2, 6.5, 3.8));
  const trunk = new THREE.CylinderGeometry(0.35, 0.5, 2.4, 5);
  trunk.translate(0, 1.2, 0);
  parts.push(trunk);

  // merge manually (avoid pulling in BufferGeometryUtils)
  let vCount = 0, iCount = 0;
  for (const g of parts) { vCount += g.attributes.position.count; iCount += g.index.count; }
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const idx = new Uint16Array(iCount);
  let vo = 0, io = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    const gi = g.index.array;
    for (let k = 0; k < gi.length; k++) idx[io + k] = gi[k] + vo;
    vo += g.attributes.position.count;
    io += gi.length;
    g.dispose();
  }
  treeGeo = new THREE.BufferGeometry();
  treeGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  treeGeo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  treeGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  return treeGeo;
}

function getTreeMaterial() {
  if (treeMat) return treeMat;
  treeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
  });
  return treeMat;
}

// deterministic per-position rng
function hash2(x, z) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();
const SPRUCE = new THREE.Color(0.062, 0.118, 0.078);
const LARCH = new THREE.Color(0.50, 0.335, 0.085);

export function buildTreesForChunk(ci, cj, lod, CHUNK) {
  const x0 = ci * CHUNK, z0 = cj * CHUNK;
  const step = lod === 0 ? 26 : 40;
  const cap = lod === 0 ? 1600 : 800;

  // collect placements first
  const placements = [];
  for (let z = z0; z < z0 + CHUNK; z += step) {
    for (let x = x0; x < x0 + CHUNK; x += step) {
      const r0 = hash2(x * 3 + 1, z * 7 + 3);
      const jx = x + (r0 - 0.5) * step * 1.7;
      const jz = z + (hash2(x * 5 + 9, z * 3 + 1) - 0.5) * step * 1.7;
      const h = terrainHeight(jx, jz);
      const slope = terrainSlope(jx, jz, 10);
      const d = forestDensity(jx, jz, h, slope);
      if (d < 0.18 || hash2(jx * 11, jz * 13) > d * 1.15) continue;
      placements.push([jx, h, jz, r0]);
      if (placements.length >= cap) break;
    }
    if (placements.length >= cap) break;
  }
  if (placements.length === 0) return null;

  const mesh = new THREE.InstancedMesh(getTreeGeometry(), getTreeMaterial(), placements.length);
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  for (let k = 0; k < placements.length; k++) {
    const [x, h, z, r] = placements[k];
    const sc = 0.75 + r * 0.7;
    _q.setFromAxisAngle(_p.set(0, 1, 0), r * Math.PI * 2);
    _s.set(sc * (0.85 + r * 0.3), sc, sc * (0.85 + r * 0.3));
    _m.compose(_p.set(x, h - 0.4, z), _q, _s);
    mesh.setMatrixAt(k, _m);
    const gold = larchMix(x, z);
    const isLarch = hash2(x * 17, z * 19) < gold * 0.75;
    _c.copy(isLarch ? LARCH : SPRUCE);
    const v = 0.8 + hash2(x * 23, z * 29) * 0.45;
    _c.r *= v; _c.g *= v; _c.b *= v;
    mesh.setColorAt(k, _c);
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  mesh.computeBoundingSphere(); // instance-aware bound for frustum culling
  return mesh;
}
