// Hand-rolled post pipeline (no addons):
//   1. scene -> HDR render target
//   2. bright-pass + radial blur from the sun's screen position -> godrays
//   3. final composite: zoom motion-blur at speed, chromatic aberration in
//      dives, godrays, ACES tonemap, vignette + heartbeat, faint grain.

import * as THREE from 'three';

const QUAD_VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const GODRAY_FRAG = /* glsl */`
varying vec2 vUv;
uniform sampler2D tScene;
uniform vec2 uSunScreen;
uniform float uIntensity;
void main() {
  vec2 dir = vUv - uSunScreen;
  vec3 acc = vec3(0.0);
  float weight = 1.0;
  float total = 0.0;
  const int TAPS = 28;
  for (int i = 0; i < TAPS; i++) {
    float t = float(i) / float(TAPS);
    vec2 uv = vUv - dir * t * 0.85;
    vec3 c = texture2D(tScene, uv).rgb;
    // bright pass: only HDR-hot pixels (sun, lit cloud edges) shaft
    float lum = dot(c, vec3(0.299, 0.587, 0.114));
    acc += c * smoothstep(0.85, 2.2, lum) * weight;
    total += weight;
    weight *= 0.955;
  }
  acc /= total;
  float dist = length(dir * vec2(1.6, 1.0));
  float falloff = smoothstep(1.25, 0.0, dist);
  gl_FragColor = vec4(acc * uIntensity * falloff, 1.0);
}`;

const FINAL_FRAG = /* glsl */`
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tGodray;
uniform float uSpeedBlur;   // 0..1
uniform float uAberration;  // 0..1
uniform float uHeartbeat;   // 0..1 pulse envelope
uniform float uWhiteout;    // 0..1
uniform float uExposure;
uniform float uTime;
uniform vec2 uSunScreen;
uniform float uSunVisible;

vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

void main() {
  vec2 centered = vUv - 0.5;
  float r2 = dot(centered, centered);

  // ---- zoom motion blur: sharp centre, streaking periphery ----
  vec3 col;
  float blurAmt = uSpeedBlur * r2 * 0.55;
  if (blurAmt > 0.0008) {
    col = vec3(0.0);
    const int S = 7;
    for (int i = 0; i < S; i++) {
      float t = (float(i) / float(S - 1) - 0.5) * blurAmt;
      // tiny chromatic split inside the blur
      vec2 uv = vUv - centered * t;
      col += texture2D(tScene, uv).rgb;
    }
    col /= float(S);
  } else {
    col = texture2D(tScene, vUv).rgb;
  }

  // ---- chromatic aberration on dives ----
  float ca = uAberration * (0.0035 + r2 * 0.012);
  if (ca > 0.0005) {
    col.r = mix(col.r, texture2D(tScene, vUv - centered * ca * 2.0).r, 0.85);
    col.b = mix(col.b, texture2D(tScene, vUv + centered * ca * 2.0).b, 0.85);
  }

  // ---- godrays ----
  col += texture2D(tGodray, vUv).rgb * uSunVisible;

  // ---- tonemap ----
  col = aces(col * uExposure);
  col = pow(col, vec3(1.0 / 2.2));

  // ---- vignette, heartbeat ----
  float vig = 1.0 - smoothstep(0.18, 0.95, r2) * 0.45;
  col *= vig;
  // heartbeat: a dark red squeeze from the edges
  float hb = uHeartbeat * smoothstep(0.06, 0.55, r2);
  col = mix(col, vec3(0.28, 0.015, 0.01), hb * 0.55);
  col *= 1.0 - hb * 0.25;

  // ---- grain ----
  col += (hash(vUv * 731.7 + fract(uTime) * 13.1) - 0.5) * 0.025;

  // ---- whiteout (crash / respawn) ----
  col = mix(col, vec3(0.97, 0.97, 0.99), uWhiteout);

  gl_FragColor = vec4(col, 1.0);
}`;

export class PostPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    const size = renderer.getSize(new THREE.Vector2());
    const pr = renderer.getPixelRatio();
    const w = Math.floor(size.x * pr), h = Math.floor(size.y * pr);

    this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: true,
      samples: 4,
    });
    this.godrayRT = new THREE.WebGLRenderTarget(w >> 1, h >> 1, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
    });

    this.quadScene = new THREE.Scene();
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadGeo = new THREE.PlaneGeometry(2, 2);

    this.godrayMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: GODRAY_FRAG,
      uniforms: {
        tScene: { value: this.sceneRT.texture },
        uSunScreen: { value: new THREE.Vector2(0.5, 0.5) },
        uIntensity: { value: 0.55 },
      },
      depthTest: false, depthWrite: false,
    });
    this.finalMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: FINAL_FRAG,
      uniforms: {
        tScene: { value: this.sceneRT.texture },
        tGodray: { value: this.godrayRT.texture },
        uSpeedBlur: { value: 0 },
        uAberration: { value: 0 },
        uHeartbeat: { value: 0 },
        uWhiteout: { value: 0 },
        uExposure: { value: 1.1 },
        uTime: { value: 0 },
        uSunScreen: { value: new THREE.Vector2(0.5, 0.5) },
        uSunVisible: { value: 0 },
      },
      depthTest: false, depthWrite: false,
    });
    this.quad = new THREE.Mesh(this.quadGeo, this.finalMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this._sunNDC = new THREE.Vector3();
  }

  setSize(w, h) {
    this.sceneRT.setSize(w, h);
    this.godrayRT.setSize(w >> 1, h >> 1);
  }

  // sunWorldDir: normalized direction toward the sun
  render(scene, camera, sunWorldDir, params) {
    const u = this.finalMat.uniforms;
    u.uSpeedBlur.value = params.speedBlur;
    u.uAberration.value = params.aberration;
    u.uHeartbeat.value = params.heartbeat;
    u.uWhiteout.value = params.whiteout;
    u.uExposure.value = params.exposure;
    u.uTime.value = params.time;

    // project the sun
    this._sunNDC.copy(sunWorldDir).multiplyScalar(40000).add(camera.position).project(camera);
    const onScreen = this._sunNDC.z < 1
      && Math.abs(this._sunNDC.x) < 1.35 && Math.abs(this._sunNDC.y) < 1.35;
    const sunScreen = this.godrayMat.uniforms.uSunScreen.value;
    sunScreen.set(this._sunNDC.x * 0.5 + 0.5, this._sunNDC.y * 0.5 + 0.5);
    u.uSunScreen.value.copy(sunScreen);
    u.uSunVisible.value = onScreen && sunWorldDir.y > -0.06 ? 1 : 0;

    // 1) scene to HDR target
    this.renderer.setRenderTarget(this.sceneRT);
    this.renderer.render(scene, camera);

    // 2) godrays
    if (u.uSunVisible.value > 0) {
      this.quad.material = this.godrayMat;
      this.renderer.setRenderTarget(this.godrayRT);
      this.renderer.render(this.quadScene, this.quadCam);
    }

    // 3) composite to screen
    this.quad.material = this.finalMat;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCam);
  }
}
