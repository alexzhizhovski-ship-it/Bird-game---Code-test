// Sky dome: analytic atmospheric scattering (Preetham-style, adapted from the
// classic three.js Sky example math), a raymarched volumetric cloud slab,
// stars, moon, and the faint golden glow of the pass far to the south.
// Also owns the day/night cycle: sun/moon position and the CPU-side palette
// (fog color, light colors) the rest of the renderer keys off.

import * as THREE from 'three';

const VERT = /* glsl */`
uniform vec3 uSunDir;
uniform float uRayleigh;
uniform float uTurbidity;
uniform float uMieCoefficient;

varying vec3 vWorldDir;
varying vec3 vSunDirection;
varying float vSunE;
varying float vSunfade;
varying vec3 vBetaR;
varying vec3 vBetaM;

const vec3 up = vec3(0.0, 1.0, 0.0);
const float e = 2.71828182845904523536028747135266249775724709369995957;
const float pi = 3.141592653589793238462643383279502884197169;

const vec3 totalRayleigh = vec3(5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5);
const float v = 4.0;
const vec3 K = vec3(0.686, 0.678, 0.666);
const vec3 MieConst = vec3(1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14);

const float cutoffAngle = 1.6110731556870734;
const float steepness = 1.5;
const float EE = 1000.0;

float sunIntensity(float zenithAngleCos) {
  zenithAngleCos = clamp(zenithAngleCos, -1.0, 1.0);
  return EE * max(0.0, 1.0 - pow(e, -((cutoffAngle - acos(zenithAngleCos)) / steepness)));
}

vec3 totalMie(float T) {
  float c = (0.2 * T) * 10e-18;
  return 0.434 * c * MieConst;
}

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldDir = worldPosition.xyz - cameraPosition;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z = gl_Position.w; // pin to far plane

  vSunDirection = normalize(uSunDir);
  vSunE = sunIntensity(dot(vSunDirection, up));
  vSunfade = 1.0 - clamp(1.0 - exp((uSunDir.y / 450000.0)), 0.0, 1.0);

  float rayleighCoefficient = uRayleigh - (1.0 * (1.0 - vSunfade));
  vBetaR = totalRayleigh * rayleighCoefficient;
  vBetaM = totalMie(uTurbidity) * uMieCoefficient;
}
`;

const FRAG = /* glsl */`
varying vec3 vWorldDir;
varying vec3 vSunDirection;
varying float vSunE;
varying float vSunfade;
varying vec3 vBetaR;
varying vec3 vBetaM;

uniform float uMieDirectionalG;
uniform float uTime;        // seconds, for cloud drift / twinkle
uniform float uCloudCover;  // 0..1
uniform float uNight;       // 0 day .. 1 deep night
uniform vec3 uMoonDir;
uniform vec3 uCamPos;
uniform float uGoalGlow;
uniform vec3 uFogColor;

const vec3 up = vec3(0.0, 1.0, 0.0);
const float pi = 3.141592653589793238462643383279502884197169;

const float rayleighZenithLength = 8.4e3;
const float mieZenithLength = 1.25e3;
const float whiteScale = 1.0748724675633854;

float rayleighPhase(float cosTheta) {
  return (3.0 / (16.0 * pi)) * (1.0 + pow(cosTheta, 2.0));
}
float hgPhase(float cosTheta, float g) {
  float g2 = pow(g, 2.0);
  float inverse = 1.0 / pow(1.0 - 2.0 * g * cosTheta + g2, 1.5);
  return (1.0 / (4.0 * pi)) * ((1.0 - g2) * inverse);
}

// ---------------- noise for clouds & stars ----------------
float chash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
float cnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(chash(i), chash(i + vec2(1, 0)), f.x),
             mix(chash(i + vec2(0, 1)), chash(i + vec2(1, 1)), f.x), f.y);
}
float cfbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * cnoise(p); p = p * 2.17 + vec2(13.7, 7.1); a *= 0.5; }
  return s;
}
vec3 hash33(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yxz + 19.19);
  return fract(vec3((p.x + p.y) * p.z, (p.x + p.z) * p.y, (p.y + p.z) * p.x));
}

// ---------------- volumetric cloud slab ----------------
const float CLOUD_BASE = 4400.0;
const float CLOUD_TOP = 5900.0;

float cloudDensity(vec3 p) {
  vec2 wind = vec2(1.0, 0.6) * uTime * 9.0;
  vec2 q = (p.xz + wind) * 0.00011;
  float cov = mix(0.62, 0.28, uCloudCover); // threshold
  float shape = cfbm(q) * 1.1;
  if (shape < cov - 0.10) return 0.0;      // early out in clear sky
  float detail = cfbm(q * 4.7 + vec2(31.7, 11.3) + uTime * 0.0015);
  float prof = smoothstep(CLOUD_BASE, CLOUD_BASE + 450.0, p.y)
             * (1.0 - smoothstep(CLOUD_TOP - 550.0, CLOUD_TOP, p.y));
  float d = smoothstep(cov, cov + 0.30, shape - (0.5 - detail) * 0.28);
  return d * prof * 1.4;
}

vec4 marchClouds(vec3 ro, vec3 rd, vec3 sunDir, vec3 sunCol, vec3 ambCol, float cosTheta) {
  // slab intersection
  if (abs(rd.y) < 0.005) return vec4(0.0);
  float t0 = (CLOUD_BASE - ro.y) / rd.y;
  float t1 = (CLOUD_TOP - ro.y) / rd.y;
  if (t0 > t1) { float tt = t0; t0 = t1; t1 = tt; }
  t0 = max(t0, 0.0);
  if (t1 <= t0) return vec4(0.0);
  t1 = min(t1, t0 + 30000.0);
  if (t0 > 60000.0) return vec4(0.0);

  const int STEPS = 26;
  float stepLen = (t1 - t0) / float(STEPS);
  float jitter = chash(rd.xy * 1234.5 + uTime);
  float t = t0 + stepLen * jitter;

  float phase = mix(hgPhase(cosTheta, 0.46) * 12.0, 1.2, 0.35);
  vec3 acc = vec3(0.0);
  float trans = 1.0;

  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * t;
    float d = cloudDensity(p);
    if (d > 0.01) {
      // sun shadow march
      float sh = 0.0;
      sh += cloudDensity(p + sunDir * 220.0);
      sh += cloudDensity(p + sunDir * 520.0) * 0.7;
      sh += cloudDensity(p + sunDir * 950.0) * 0.4;
      float light = exp(-sh * 2.6);
      // powder effect: dark cores feel dense
      float powder = 1.0 - exp(-d * 5.0);
      vec3 c = sunCol * light * phase * powder + ambCol * (0.5 + 0.5 * light);
      float a = 1.0 - exp(-d * stepLen * 0.0042);
      acc += c * a * trans;
      trans *= 1.0 - a;
      if (trans < 0.02) break;
    }
    t += stepLen;
  }
  // distance fade into haze
  float fade = exp(-max(t0 - 9000.0, 0.0) * 0.00006);
  return vec4(acc, (1.0 - trans) * fade);
}

// ---------------- stars ----------------
float stars(vec3 dir) {
  // slow celestial rotation
  float a = uTime * 0.004;
  vec3 d = vec3(dir.x * cos(a) - dir.z * sin(a), dir.y, dir.x * sin(a) + dir.z * cos(a));
  vec3 p = d * 290.0;
  vec3 id = floor(p);
  vec3 f = fract(p) - 0.5;
  vec3 r = hash33(id);
  float mag = pow(r.z, 18.0);
  float dist = length(f - (r.xyz - 0.5) * 0.7);
  float star = smoothstep(0.35, 0.0, dist) * mag;
  float twinkle = 0.7 + 0.3 * sin(uTime * (2.0 + r.x * 4.0) + r.y * 31.0);
  return star * twinkle * 5.0;
}

void main() {
  vec3 direction = normalize(vWorldDir);

  // ------ atmospheric scattering ------
  float zenithAngle = acos(max(0.0, dot(up, direction)));
  float inverse = 1.0 / (cos(zenithAngle) + 0.15 * pow(93.885 - ((zenithAngle * 180.0) / pi), -1.253));
  float sR = rayleighZenithLength * inverse;
  float sM = mieZenithLength * inverse;

  vec3 Fex = exp(-(vBetaR * sR + vBetaM * sM));

  float cosTheta = dot(direction, vSunDirection);
  float rPhase = rayleighPhase(cosTheta * 0.5 + 0.5);
  vec3 betaRTheta = vBetaR * rPhase;
  float mPhase = hgPhase(cosTheta, uMieDirectionalG);
  vec3 betaMTheta = vBetaM * mPhase;

  vec3 Lin = pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * (1.0 - Fex), vec3(1.5));
  Lin *= mix(vec3(1.0),
             pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * Fex, vec3(0.5)),
             clamp(pow(1.0 - dot(up, vSunDirection), 5.0), 0.0, 1.0));

  float sundisk = smoothstep(0.9999566769, 0.9999766769, cosTheta);
  vec3 L0 = vec3(0.1) * Fex;
  L0 += (vSunE * 1900.0 * Fex) * sundisk;

  vec3 texColor = (Lin + L0) * 0.04 + vec3(0.0, 0.0003, 0.00075);
  vec3 sky = pow(texColor, vec3(1.0 / (1.2 + (1.2 * vSunfade)))) * whiteScale;
  // keep HDR-ish energy for the bloom/godrays to find
  sky *= 0.5;
  sky += (vSunE * 0.9 * Fex) * sundisk * vec3(1.0, 0.96, 0.92) * 0.05;

  // ------ night ------
  float night = uNight;
  vec3 nightZenith = vec3(0.012, 0.018, 0.038);
  vec3 nightHorizon = vec3(0.035, 0.042, 0.066);
  vec3 nightSky = mix(nightHorizon, nightZenith, clamp(direction.y * 1.6, 0.0, 1.0));

  // moon
  float cosMoon = dot(direction, normalize(uMoonDir));
  float moondisk = smoothstep(0.99988, 0.99996, cosMoon);
  vec3 moonCol = vec3(0.95, 0.97, 1.0);
  nightSky += moonCol * moondisk * 1.6;
  nightSky += moonCol * pow(max(cosMoon, 0.0), 280.0) * 0.18; // halo
  nightSky += vec3(0.9, 0.93, 1.0) * stars(direction) * smoothstep(0.0, 0.15, direction.y);

  sky = mix(sky, nightSky, night);

  // ------ clouds ------
  float dayLight = 1.0 - night;
  vec3 sunCol = mix(vec3(1.0, 0.55, 0.28), vec3(1.0, 0.95, 0.88),
                    clamp(vSunDirection.y * 2.4, 0.0, 1.0)) * dayLight
              + moonCol * 0.06 * night;
  vec3 ambCol = mix(vec3(0.20, 0.26, 0.38), vec3(0.38, 0.45, 0.58),
                    clamp(vSunDirection.y * 2.0, 0.0, 1.0)) * dayLight
              + vec3(0.020, 0.025, 0.045) * night;
  float cosLight = mix(cosTheta, dot(direction, normalize(uMoonDir)), night);
  vec4 clouds = marchClouds(uCamPos, direction,
                            normalize(mix(vSunDirection, normalize(uMoonDir), night)),
                            sunCol, ambCol, cosLight);
  sky = mix(sky, clouds.rgb, clouds.a);

  // ------ the pass, far to the south: a faint promise of light ------
  vec3 goalDir = normalize(vec3(0.06, 0.045, -1.0));
  float g = pow(max(dot(direction, goalDir), 0.0), 240.0);
  sky += vec3(1.0, 0.75, 0.42) * g * uGoalGlow * (0.75 + 0.25 * sin(uTime * 0.7));

  // ------ blend to fog at the horizon so terrain melts into sky ------
  float horizonBlend = 1.0 - smoothstep(-0.015, 0.06, direction.y);
  sky = mix(sky, uFogColor, horizonBlend * 0.85);

  gl_FragColor = vec4(sky, 1.0);
}
`;

// ---------------------------------------------------------------------------

function lerpColor(stops, t) {
  // stops: [pos, Color] sorted ascending
  if (t <= stops[0][0]) return stops[0][1].clone();
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const k = (t - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      return stops[i - 1][1].clone().lerp(stops[i][1], k);
    }
  }
  return stops[stops.length - 1][1].clone();
}

const C = (hex) => new THREE.Color(hex);
const HORIZON_STOPS = [
  [-0.30, C(0x070a12)], [-0.10, C(0x1a1d2c)], [-0.02, C(0x564a56)],
  [0.02, C(0xc88a5e)], [0.09, C(0xd9b08a)], [0.22, C(0xbccbdb)], [0.6, C(0xc3d2e2)],
];
const ZENITH_STOPS = [
  [-0.30, C(0x04060d)], [-0.08, C(0x0a1020)], [0.02, C(0x27406b)],
  [0.12, C(0x3a64a0)], [0.35, C(0x4a7ec0)], [0.6, C(0x5288cc)],
];
const SUNCOL_STOPS = [
  [-0.10, C(0x223048)], [0.0, C(0xff7b33)], [0.06, C(0xffb070)],
  [0.16, C(0xffd9b0)], [0.4, C(0xfff2e0)],
];

export class Sky {
  constructor(scene, env) {
    this.env = env;
    this.uniforms = {
      uSunDir: env.sunDirUniform,
      uRayleigh: { value: 2.0 },
      uTurbidity: { value: 3.6 },
      uMieCoefficient: { value: 0.004 },
      uMieDirectionalG: { value: 0.8 },
      uTime: env.timeUniform,
      uCloudCover: { value: 0.45 },
      uNight: { value: 0 },
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uCamPos: { value: new THREE.Vector3() },
      uGoalGlow: { value: 0.6 },
      uFogColor: { value: new THREE.Color(0xbccbdb) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.scale.setScalar(48000);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    scene.add(this.mesh);

    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.sunElev = 0.5;
    this.horizonColor = new THREE.Color();
    this.zenithColor = new THREE.Color();
    this.sunColor = new THREE.Color();
    this.nightF = 0;
  }

  // timeHours: 0..24 game time. Autumn day: sunrise ~7.3, sunset ~18.4.
  update(timeHours, camPos) {
    const t = timeHours;
    const dayT = (t - 7.3) / (18.4 - 7.3);
    let elevDeg, azDeg;
    if (dayT >= 0 && dayT <= 1) {
      elevDeg = 34 * Math.sin(Math.PI * dayT);
      azDeg = 108 + dayT * 144; // ESE -> WSW, through south
    } else {
      const nightT = ((t < 7.3 ? t + 24 : t) - 18.4) / (7.3 + 24 - 18.4);
      elevDeg = -42 * Math.sin(Math.PI * nightT);
      azDeg = 252 + nightT * 216;
    }
    const elev = THREE.MathUtils.degToRad(elevDeg);
    const az = THREE.MathUtils.degToRad(azDeg);
    this.sunDir.set(
      Math.sin(az) * Math.cos(elev),
      Math.sin(elev),
      Math.cos(az) * Math.cos(elev)
    ).normalize();
    this.sunElev = Math.sin(elev);

    // moon roughly opposite the sun, offset so both can share twilight
    const mt = ((t < 7.3 ? t + 24 : t) - 19.0) / 12.0;
    const mElev = THREE.MathUtils.degToRad(38 * Math.sin(Math.PI * THREE.MathUtils.clamp(mt, 0, 1)));
    const mAz = THREE.MathUtils.degToRad(120 + THREE.MathUtils.clamp(mt, 0, 1) * 130);
    this.moonDir.set(
      Math.sin(mAz) * Math.cos(mElev),
      Math.sin(mElev),
      Math.cos(mAz) * Math.cos(mElev)
    ).normalize();

    this.nightF = THREE.MathUtils.smoothstep(-this.sunElev, -0.02, 0.10);

    this.env.sunDirUniform.value.copy(this.sunDir);
    this.uniforms.uNight.value = this.nightF;
    this.uniforms.uMoonDir.value.copy(this.moonDir);
    this.uniforms.uCamPos.value.copy(camPos);
    this.mesh.position.copy(camPos);

    this.horizonColor.copy(lerpColor(HORIZON_STOPS, this.sunElev));
    this.zenithColor.copy(lerpColor(ZENITH_STOPS, this.sunElev));
    this.sunColor.copy(lerpColor(SUNCOL_STOPS, this.sunElev));
    this.uniforms.uFogColor.value.copy(this.horizonColor);
  }
}
