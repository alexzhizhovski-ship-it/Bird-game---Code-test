// Procedural Alpine heightfield. Pure math, no three.js dependency, so the
// flight physics, thermal placement and tree scattering can all query the same
// ground truth that the terrain mesh is built from.
//
// Coordinate system: meters. +X = east, -Z = south (direction of migration),
// +Y = altitude above sea level.

// ---------------------------------------------------------------------------
// 2D gradient noise (Perlin-style) with a fixed permutation, so the world is
// identical on every machine.
// ---------------------------------------------------------------------------

const PERM = new Uint8Array(512);
{
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}

const GRAD = new Float32Array([
  1, 1, -1, 1, 1, -1, -1, -1,
  1, 0, -1, 0, 0, 1, 0, -1,
]);

function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

export function noise2(x, y) {
  const X = Math.floor(x), Y = Math.floor(y);
  const xf = x - X, yf = y - Y;
  const xi = X & 255, yi = Y & 255;

  const g = (hash, dx, dy) => {
    const h = (hash & 7) * 2;
    return GRAD[h] * dx + GRAD[h + 1] * dy;
  };

  const aa = PERM[PERM[xi] + yi];
  const ab = PERM[PERM[xi] + yi + 1];
  const ba = PERM[PERM[xi + 1] + yi];
  const bb = PERM[PERM[xi + 1] + yi + 1];

  const u = fade(xf), v = fade(yf);
  const x1 = g(aa, xf, yf) + u * (g(ba, xf - 1, yf) - g(aa, xf, yf));
  const x2 = g(ab, xf, yf - 1) + u * (g(bb, xf - 1, yf - 1) - g(ab, xf, yf - 1));
  return x1 + v * (x2 - x1); // roughly [-1, 1]
}

export function fbm(x, y, octaves = 5, lacunarity = 2.0, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// Ridged multifractal: sharp crests, the signature shape of young fold
// mountains like the Alps.
function ridged(x, y, octaves = 5, lacunarity = 2.05, gain = 0.52) {
  let amp = 0.55, freq = 1, sum = 0, norm = 0, weight = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise2(x * freq, y * freq));
    n = n * n * weight;
    weight = Math.min(1, Math.max(0, n * 1.6));
    sum += n * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm; // [0, 1]-ish
}

function smoothstep(a, b, t) {
  t = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// The heightfield itself
// ---------------------------------------------------------------------------

export const SEA = 0;
export const SNOWLINE = 2450;   // autumn snowline, meters
export const TREELINE = 2050;
export const CLOUDBASE = 4400;

export function terrainHeight(x, z) {
  // Domain warp gives the ridges a folded, geological look instead of
  // straight noise lines.
  const wx = x + 900 * fbm(x * 0.00009 + 13.7, z * 0.00009 - 4.2, 3);
  const wz = z + 900 * fbm(x * 0.00009 - 7.1, z * 0.00009 + 9.3, 3);

  // Broad massif shape: rolling base elevation 700–1500 m.
  const base = 1050 + 420 * fbm(wx * 0.000055, wz * 0.000055, 3);

  // Mountain density mask — some areas are high massifs, others broad valleys.
  const mass = smoothstep(-0.5, 0.45, fbm(wx * 0.00006 + 31.4, wz * 0.00006 - 17.9, 3));

  // Main ridge relief. z frequency higher than x so chains trend east-west,
  // like the Alpine arc, with the migration crossing them broadside.
  const relief = ridged(wx * 0.00021, wz * 0.00031, 6);

  // Glacial valley carving: deep U-valleys following low-frequency channels.
  const channel = Math.abs(fbm(wx * 0.00011 + 5.5, wz * 0.000165 - 2.8, 4));
  const carve = smoothstep(0.02, 0.30, channel); // 0 in valley floor, 1 on slopes

  let h = base + relief * 3400 * (0.3 + 0.7 * mass) * (0.18 + 0.82 * carve);

  // Authored start area: a massif shoulder at the origin for the opening
  // perch, and a broad glacial trench just south of it so the first leap is
  // over a real valley.
  const massifD2 = (x * 0.00040) ** 2 + ((z - 700) * 0.00040) ** 2;
  h += 1500 * Math.exp(-massifD2);
  const trenchD2 = (x * 0.00011) ** 2 + ((z + 4800) * 0.00030) ** 2;
  const trench = Math.exp(-trenchD2);
  h = h * (1 - trench * 0.8) + 700 * trench * 0.8;

  // Glacial lake basin in the trench (water plane sits at 642 m).
  const lakeD2 = ((x - 2600) * 0.00085) ** 2 + ((z + 5200) * 0.00085) ** 2;
  const lakeW = Math.exp(-lakeD2 * lakeD2);
  h = h * (1 - lakeW) + 598 * lakeW;

  // Valley floors flatten out (sediment fill).
  const floor = 640 + 240 * fbm(wx * 0.00004, wz * 0.00004, 2);
  if (h < floor + 220) {
    const t = smoothstep(floor - 260, floor + 220, h);
    h = floor - 40 + (220 + 40) * t * t;
  }
  return h;
}

// Central-difference gradient; also used analytically for normals so chunk
// borders never show lighting seams.
export function terrainNormal(x, z, eps = 4) {
  const hL = terrainHeight(x - eps, z);
  const hR = terrainHeight(x + eps, z);
  const hD = terrainHeight(x, z - eps);
  const hU = terrainHeight(x, z + eps);
  const nx = (hL - hR) / (2 * eps);
  const nz = (hD - hU) / (2 * eps);
  const inv = 1 / Math.hypot(nx, 1, nz);
  return [nx * inv, 1 * inv, nz * inv];
}

export function terrainSlope(x, z, eps = 6) {
  const n = terrainNormal(x, z, eps);
  return 1 - n[1]; // 0 = flat, ~1 = cliff
}

// Forest suitability 0..1 (autumn spruce/larch belt below the treeline).
export function forestDensity(x, z, h, slope) {
  if (h === undefined) h = terrainHeight(x, z);
  if (slope === undefined) slope = terrainSlope(x, z);
  const altitude = smoothstep(TREELINE, TREELINE - 350, h) * smoothstep(450, 700, h);
  const gentle = smoothstep(0.62, 0.30, slope);
  const patches = smoothstep(-0.25, 0.35, fbm(x * 0.0009 + 71.3, z * 0.0009 - 22.8, 3));
  return altitude * gentle * patches;
}

// Larch fraction inside a forest patch (turns gold in autumn).
export function larchMix(x, z) {
  return smoothstep(-0.2, 0.5, fbm(x * 0.0016 - 3.1, z * 0.0016 + 8.7, 2));
}
