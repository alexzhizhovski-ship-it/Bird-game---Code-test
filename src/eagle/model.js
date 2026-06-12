// Procedural golden eagle. No external assets: the body is a lathe, the
// wings are three bone groups per side carrying panel meshes plus individual
// feather meshes (coverts, secondaries, seven splayed primaries) and a fanned
// tail. Every flight feather has a tiny angular spring so it lags the
// wingbeat and flutters in the wind.
//
// Bird convention: forward = -Z (matches the camera), up = +Y, span = ±X.

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// materials (shared)
// ---------------------------------------------------------------------------
const M = {};
function materials() {
  if (M.body) return M;
  const std = (color, side = THREE.FrontSide, rough = 0.92) =>
    new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, side });
  M.body = std(0x2e2014);
  M.featherDark = std(0x271b10, THREE.DoubleSide);
  M.featherMid = std(0x3a2a18, THREE.DoubleSide);
  M.featherPale = std(0x55402a, THREE.DoubleSide);
  M.covertGold = std(0x6b4a22, THREE.DoubleSide);
  M.nape = std(0x8a5e26);
  M.beak = std(0x3b3b38, THREE.FrontSide, 0.55);
  M.beakTip = std(0x191917, THREE.FrontSide, 0.45);
  M.eye = std(0x140e06, THREE.FrontSide, 0.25);
  return M;
}

// ---------------------------------------------------------------------------
// feather geometry: shaft along +Z (trailing), width along X, slight camber
// ---------------------------------------------------------------------------
function featherGeometry(len, width, tipRound = 0.6) {
  const segs = 5;
  const pos = [];
  const idx = [];
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    let w = Math.sin(Math.min(t * 1.7, 1) * Math.PI * 0.5);
    w *= 1 - Math.pow(Math.max(0, (t - (1 - tipRound)) / tipRound), 2) * 0.9;
    const hw = (width / 2) * Math.max(w, 0.06);
    const y = Math.sin(t * Math.PI) * len * 0.045; // camber
    pos.push(-hw, y, t * len, hw, y, t * len);
    if (s < segs) {
      const a = s * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// wing panel: tapered flat box following the bone (along ±X), chord backward
function panelGeometry(span, chordRoot, chordTip, thick = 0.02) {
  const g = new THREE.BoxGeometry(span, thick, 1, 1, 1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const t = x / span + 0.5; // 0 root .. 1 tip
    const chord = chordRoot + (chordTip - chordRoot) * t;
    p.setZ(i, (p.getZ(i) + 0.5) * chord - chord * 0.25);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------

export class EagleModel {
  constructor() {
    const mat = materials();
    this.group = new THREE.Group();
    this.feathers = []; // spring-animated feathers

    // ---- body ----
    const profile = [];
    const bodyPts = [
      [-0.43, 0.012], [-0.36, 0.05], [-0.24, 0.095], [-0.08, 0.13],
      [0.06, 0.135], [0.18, 0.115], [0.28, 0.085], [0.355, 0.055], [0.40, 0.02],
    ];
    for (const [z, r] of bodyPts) profile.push(new THREE.Vector2(Math.max(r, 0.001), z));
    const bodyGeo = new THREE.LatheGeometry(profile, 14);
    bodyGeo.rotateX(-Math.PI / 2); // axis -> Z, head toward -Z
    bodyGeo.scale(1.15, 0.95, 1);
    const body = new THREE.Mesh(bodyGeo, mat.body);
    body.castShadow = true;
    this.group.add(body);

    // ---- head ----
    this.head = new THREE.Group();
    this.head.position.set(0, 0.075, -0.40);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.072, 14, 10), mat.body);
    skull.scale.set(0.85, 0.9, 1.15);
    this.head.add(skull);
    const nape = new THREE.Mesh(new THREE.SphereGeometry(0.074, 12, 8), mat.nape);
    nape.scale.set(0.8, 0.82, 1.05);
    nape.position.set(0, 0.012, 0.035);
    this.head.add(nape);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.085, 8), mat.beak);
    beak.rotation.x = -Math.PI / 2 - 0.18;
    beak.position.set(0, -0.005, -0.085);
    this.head.add(beak);
    const hook = new THREE.Mesh(new THREE.ConeGeometry(0.013, 0.045, 6), mat.beakTip);
    hook.rotation.x = -Math.PI / 2 - 0.75;
    hook.position.set(0, -0.022, -0.118);
    this.head.add(hook);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 8, 6), mat.eye);
      eye.position.set(s * 0.045, 0.018, -0.045);
      this.head.add(eye);
    }
    this.group.add(this.head);

    // ---- tail ----
    this.tail = new THREE.Group();
    this.tail.position.set(0, 0.01, 0.38);
    this.tailFeathers = [];
    const tailGeo = featherGeometry(0.34, 0.075);
    for (let i = 0; i < 7; i++) {
      const f = new THREE.Mesh(tailGeo, i % 2 ? mat.featherMid : mat.featherDark);
      const holder = new THREE.Group();
      holder.add(f);
      this.tail.add(holder);
      this.tailFeathers.push({ holder, idx: i - 3 });
    }
    this.group.add(this.tail);

    // ---- wings ----
    this.wings = {};
    for (const side of [-1, 1]) {
      this.wings[side] = this._buildWing(side, mat);
    }

    // eye anchor for the first-person camera
    this.eyeAnchor = new THREE.Object3D();
    this.eyeAnchor.position.set(0, 0.115, -0.43);
    this.group.add(this.eyeAnchor);

    // animation state
    this.flapPhase = 0;
    this.pose = { flap: 0, fold: 0, flare: 0, bank: 0, perch: 0, speed: 16 };
    this._tmp = { flapVel: 0 };
  }

  _buildWing(side, mat) {
    // side: -1 left (-X), +1 right (+X)
    const S = side;
    const shoulder = new THREE.Group();
    shoulder.position.set(S * 0.13, 0.06, -0.06);
    this.group.add(shoulder);

    const arm = new THREE.Group();
    shoulder.add(arm);
    const armLen = 0.30;
    const armPanel = new THREE.Mesh(panelGeometry(armLen, 0.34, 0.30), mat.featherMid);
    armPanel.position.set(S * armLen / 2, 0, 0.05);
    armPanel.castShadow = true;
    arm.add(armPanel);

    const forearm = new THREE.Group();
    forearm.position.set(S * armLen, 0, 0);
    arm.add(forearm);
    const foreLen = 0.28;
    const forePanel = new THREE.Mesh(panelGeometry(foreLen, 0.30, 0.24), mat.featherMid);
    forePanel.position.set(S * foreLen / 2, 0, 0.06);
    forePanel.castShadow = true;
    forearm.add(forePanel);

    const hand = new THREE.Group();
    hand.position.set(S * foreLen, 0, 0);
    forearm.add(hand);
    const handLen = 0.20;
    const handPanel = new THREE.Mesh(panelGeometry(handLen, 0.22, 0.13), mat.featherDark);
    handPanel.position.set(S * handLen / 2, 0, 0.02);
    hand.add(handPanel);

    // coverts: warm row along the leading top of arm+forearm
    const covertGeo = featherGeometry(0.13, 0.06);
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      const f = new THREE.Mesh(covertGeo, mat.covertGold);
      f.position.set(S * (0.04 + t * (armLen + foreLen - 0.10)), 0.012, -0.02);
      f.rotation.y = S * 0.15;
      (t < 0.55 ? arm : forearm).add(f);
      if (t >= 0.55) f.position.x -= S * armLen;
    }

    // secondaries: trailing edge of arm + forearm
    const featherRefs = [];
    const secGeo = featherGeometry(0.30, 0.085);
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      const holder = new THREE.Group();
      const f = new THREE.Mesh(secGeo, i % 2 ? mat.featherDark : mat.featherMid);
      holder.add(f);
      const onArm = t < 0.5;
      const local = onArm ? t / 0.5 : (t - 0.5) / 0.5;
      holder.position.set(
        S * (onArm ? 0.03 + local * (armLen - 0.03) : 0.02 + local * (foreLen - 0.02)),
        -0.004, 0.16);
      holder.rotation.y = S * (0.06 + t * 0.10);
      (onArm ? arm : forearm).add(holder);
      featherRefs.push({ holder, rest: 0, k: 90, d: 9, wind: 0.35 + t * 0.3, angle: 0, vel: 0, axis: 'x' });
    }

    // primaries: the seven fingers
    const primaries = [];
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      const len = 0.30 + Math.sin(t * Math.PI * 0.62) * 0.21;
      const holder = new THREE.Group();
      const f = new THREE.Mesh(featherGeometry(len, 0.072, 0.45), mat.featherDark);
      holder.add(f);
      holder.position.set(S * (0.02 + t * (handLen + 0.02)), 0, 0.02);
      holder.rotation.y = S * (0.10 + t * 0.95); // fan outward-back
      hand.add(holder);
      featherRefs.push({ holder, rest: 0, k: 70, d: 7, wind: 0.6 + t * 0.7, angle: 0, vel: 0, axis: 'x' });
      primaries.push(holder);
    }

    this.feathers.push(...featherRefs);
    return { shoulder, arm, forearm, hand, primaries, side: S };
  }

  // -------------------------------------------------------------------------
  // anim: { flapping(bool), flapPower 0..1, fold 0..1, flare 0..1,
  //         bank rad, speed m/s, perch 0..1, dt }
  // -------------------------------------------------------------------------
  update(anim, time) {
    const dt = Math.min(anim.dt, 0.05);
    const P = this.pose;

    // smooth pose params
    const move = (cur, target, rate) => cur + (target - cur) * Math.min(1, rate * dt);
    P.fold = move(P.fold, anim.fold, 6);
    P.flare = move(P.flare, anim.flare, 8);
    P.perch = move(P.perch, anim.perch, 4);
    P.bank = move(P.bank, anim.bank, 5);
    P.speed = move(P.speed, anim.speed, 4);

    // flap oscillator
    if (anim.flapping) {
      this.flapPhase += dt * Math.PI * 2 * (2.0 + anim.flapPower * 0.7);
      P.flap = move(P.flap, 1, 8);
    } else {
      // finish the stroke smoothly, settle at glide
      this.flapPhase += dt * Math.PI * 2 * 1.6;
      P.flap = move(P.flap, 0, 3.5);
      if (P.flap < 0.02) this.flapPhase = 0;
    }
    const ph = this.flapPhase;
    const stroke = Math.sin(ph);             // +1 top, -1 bottom
    const strokeLag = Math.sin(ph - 0.7);
    const strokeLag2 = Math.sin(ph - 1.3);

    for (const side of [-1, 1]) {
      const W = this.wings[side];
      const S = side;

      // base glide: slight dihedral, gentle forward
      let shoulderZ = -S * 0.13;             // tips up
      let shoulderY = S * 0.06;
      let armY = S * 0.04;
      let foreY = -S * 0.10;
      let handY = -S * 0.12;
      let handZ = 0;

      // flap
      const amp = 0.85 * P.flap;
      shoulderZ += -S * stroke * amp;
      // wrist lags, twists on upstroke
      const up = Math.max(0, stroke) * P.flap;
      foreY += -S * Math.max(0, strokeLag) * 0.35 * P.flap;
      handY += -S * Math.max(0, strokeLag2) * 0.55 * P.flap;
      handZ += -S * strokeLag2 * 0.25 * P.flap;

      // NOTE on signs: rotation.y = -S * θ sweeps a wing BACK by θ on either side.
      // tuck/dive fold: sweep arm back, fold wrist, rake hand into the falcon M
      shoulderY += -S * 0.75 * P.fold;
      foreY += -S * 0.85 * P.fold;
      handY += -S * 0.80 * P.fold;
      shoulderZ += S * 0.18 * P.fold;        // tips drop slightly

      // flare: wings thrown forward and high
      shoulderY += S * 0.35 * P.flare;
      shoulderZ += -S * 0.35 * P.flare;
      // perch: fold the Z — arm back, forearm doubles back, hand along the body
      shoulderY += -S * 0.95 * P.perch;
      foreY += -S * 2.45 * P.perch;
      handY += -S * 0.50 * P.perch;
      shoulderZ += S * 0.28 * P.perch;

      // banking: subtle asymmetric twist (aileron)
      const ail = THREE.MathUtils.clamp(P.bank, -0.9, 0.9) * 0.12;
      W.shoulder.rotation.set(P.flare * 0.45 + anim.aoa * 0.3, shoulderY, shoulderZ + ail);
      W.arm.rotation.set(0, armY, S * ail);
      W.forearm.rotation.set(0, foreY, 0);
      W.hand.rotation.set(handZ * 0.3, handY, handZ);

      // primaries spread at low speed / flare, sweep at high speed
      const spread = THREE.MathUtils.clamp(1.25 - P.speed / 38, 0.25, 1) + P.flare * 0.3;
      for (let i = 0; i < W.primaries.length; i++) {
        const t = i / 6;
        W.primaries[i].rotation.y = S * (0.10 + t * 0.95 * spread + (1 - spread) * 0.18);
      }
    }

    // feather springs: lag + wind flutter
    const windAmp = Math.min(P.speed / 60, 1.2);
    for (let i = 0; i < this.feathers.length; i++) {
      const f = this.feathers[i];
      const flutter = Math.sin(time * (7.0 + (i % 5)) + i * 1.7) * 0.016 * windAmp * f.wind;
      const target = f.rest + Math.max(0, Math.sin(ph - 1.0)) * 0.22 * this.pose.flap + flutter
                   + windAmp * 0.05 * f.wind;
      const acc = (target - f.angle) * f.k - f.vel * f.d;
      f.vel += acc * dt;
      f.angle += f.vel * dt;
      f.holder.rotation.x = THREE.MathUtils.clamp(f.angle, -0.5, 0.6);
    }

    // tail: spread when slow/flaring/turning, twist with bank
    const tSpread = THREE.MathUtils.clamp(0.5 + P.flare * 0.8 + Math.abs(P.bank) * 0.4
                    + Math.max(0, 1 - P.speed / 22) * 0.5, 0.35, 1.5);
    for (const tf of this.tailFeathers) {
      tf.holder.rotation.y = tf.idx * 0.085 * tSpread;
    }
    this.tail.rotation.x = 0.05 + P.flare * 0.45 - anim.aoa * 0.4;
    this.tail.rotation.z = -P.bank * 0.35;

    // head: stays level-ish through banking (raptor head stabilisation)
    this.head.rotation.z = -P.bank * 0.55;
    this.head.rotation.x = anim.aoa * 0.3 - P.flare * 0.2;

    // subtle body bob with the wingbeat (consumed by the camera rig)
    this.bobOffset = -stroke * 0.035 * this.pose.flap;
  }

  setFirstPerson(fp) {
    this.head.visible = !fp;
  }
}
