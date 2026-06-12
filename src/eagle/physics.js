// Soaring flight model. The eagle is a point mass with airspeed V along a
// flight-path direction (yaw, pitch) plus a bank angle:
//  - speed and altitude trade through gravity along the path (dive to gain
//    speed, zoom to trade it back),
//  - a glide polar adds inherent sink, so altitude is a resource,
//  - turns are coordinated: rate = g·tan(bank)/V (tight at low speed),
//  - the air itself moves (thermals, ridge lift, wind) and simply carries
//    the bird — which is exactly how real soaring works.

import * as THREE from 'three';

const G = 9.81;
const V_STALL = 8.5;
const V_TRIM = 16;

export class FlightPhysics {
  constructor(spawn) {
    this.pos = new THREE.Vector3().copy(spawn);
    this.yaw = 0;            // 0 = facing -Z (south)
    this.pitch = 0;          // flight path angle
    this.bank = 0;
    this.V = V_TRIM;

    this.bankTarget = 0;
    this.pitchTarget = 0;
    this.flapping = false;
    this.tuck = 0;           // 0..1
    this.flare = 0;          // 0..1

    this.stamina = 1.0;
    this.exhausted = false;

    this.airVel = new THREE.Vector3();
    this.vel = new THREE.Vector3();   // world velocity incl. air (for FX)
    this.climbRate = 0;
    this.flapPhase = 0;
    this.stalled = false;

    this._fwd = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  // sink rate of the glide polar (m/s, positive down)
  sinkRate(v) {
    const flareDrag = 1 + this.flare * 5.0;
    return (0.00133 * v * v + 9.0 / Math.max(v, 4)) * flareDrag;
  }

  // terminal-ish speed for the current configuration
  vTerminal() {
    if (this.flare > 0.5) return 19;
    return 42 + this.tuck * 38; // clean glide 42 .. full stoop ~80
  }

  forward(out) {
    this._euler.set(this.pitch, this.yaw, 0);
    out.set(0, 0, -1).applyEuler(this._euler);
    return out;
  }

  orientation() {
    this._euler.set(this.pitch, this.yaw, this.bank);
    this._quat.setFromEuler(this._euler);
    return this._quat;
  }

  update(dt, input, air) {
    // ----- control surfaces approach their targets -----
    this.tuck = THREE.MathUtils.lerp(this.tuck, input.tuck ? 1 : 0, Math.min(1, 5 * dt));
    this.flare = THREE.MathUtils.lerp(this.flare, input.flare ? 1 : 0, Math.min(1, 7 * dt));

    const sluggish = this.exhausted ? 0.45 : 1;
    const bankT = THREE.MathUtils.clamp(input.stickX, -1, 1) * 1.15 * sluggish;
    let pitchT = THREE.MathUtils.clamp(-input.stickY, -1, 1) * 0.62 * sluggish;
    pitchT += -0.55 * this.tuck + 0.35 * this.flare;

    this.bank += (bankT - this.bank) * Math.min(1, 3.2 * dt);
    this.pitch += (pitchT - this.pitch) * Math.min(1, 2.6 * dt);

    // ----- stall: below flying speed the nose drops, no matter what -----
    this.stalled = this.V < V_STALL;
    if (this.stalled) {
      const drop = (V_STALL - this.V) * 1.1;
      this.pitch -= drop * dt;
      this.bank *= 1 - Math.min(1, 2.5 * dt);
    }

    // ----- coordinated turn -----
    const turnRate = (G * Math.tan(this.bank * 0.9)) / Math.max(this.V, 6);
    this.yaw -= turnRate * dt;

    // ----- flapping -----
    this.flapping = input.flap && !this.exhausted && this.stamina > 0.005;
    let thrust = 0;
    if (this.flapping) {
      this.flapPhase += dt * Math.PI * 2 * 2.1;
      const stroke = Math.max(0, Math.sin(this.flapPhase - 1.4));
      const effFade = THREE.MathUtils.clamp(1.25 - this.V / 30, 0.15, 1);
      thrust = (1.2 + 4.2 * stroke) * effFade;
      this.stamina -= dt * 0.024;
    } else {
      this.stamina += dt * (this.V > 1 ? 0.0045 : 0);
    }
    this.stamina = THREE.MathUtils.clamp(this.stamina, 0, 1);
    if (this.stamina <= 0.001) this.exhausted = true;
    if (this.exhausted && this.stamina > 0.3) this.exhausted = false;

    // ----- energy along the flight path -----
    // The glide polar is the bookkeeping: at neutral stick the gravity gained
    // descending the glide slope exactly pays the polar drag, so speed holds.
    // Pitching down converts altitude to speed; pitching up trades it back.
    const sink = this.sinkRate(this.V);
    const sinkAngle = Math.atan2(sink, this.V) * (1 - 0.55 * Math.min(1, thrust / 3));
    const pathPitch = this.pitch - sinkAngle;

    const polarDrag = (G * sink / Math.max(this.V, 4)) * (1 - 0.65 * this.tuck);
    // extra parasitic drag beyond the configuration's design speed
    const vT = this.vTerminal();
    const v0 = vT * 0.55;
    const over = Math.max(0, (this.V - v0) / (vT - v0));
    const extraDrag = G * over * over;

    let dV = (-G * Math.sin(pathPitch) - polarDrag - extraDrag + thrust) * dt;
    // a real bird trims itself back toward cruise when you let the stick go
    if (Math.abs(input.stickY) < 0.2 && this.tuck < 0.3 && this.V < V_TRIM) {
      dV += (V_TRIM - this.V) * 0.09 * dt;
    }
    this.V = Math.max(2, this.V + dV);

    // ----- integrate position -----
    this._euler.set(pathPitch, this.yaw, 0);
    this._fwd.set(0, 0, -1).applyEuler(this._euler);

    air.velocityAt(this.pos, this.airVel);
    this.vel.copy(this._fwd).multiplyScalar(this.V).add(this.airVel);
    this.pos.addScaledVector(this.vel, dt);
    this.climbRate = this.vel.y;
  }

  // gentle reset after a respawn
  resetAt(pos, yaw = 0) {
    this.pos.copy(pos);
    this.yaw = yaw;
    this.pitch = 0;
    this.bank = 0;
    this.V = V_TRIM;
    this.stamina = Math.max(this.stamina, 0.55);
    this.exhausted = false;
    this.tuck = 0; this.flare = 0;
  }
}

// ---------------------------------------------------------------------------
// Input: pointer-lock mouse as a virtual stick + keys.
// ---------------------------------------------------------------------------

export class Input {
  constructor(domElement) {
    this.dom = domElement;
    this.stickX = 0;       // -1..1 bank
    this.stickY = 0;       // -1..1 (positive = mouse moved down = pitch up? no: -stickY in physics)
    this.flap = false;
    this.tuck = false;
    this.flare = false;
    this.locked = false;
    this.onToggleCamera = null;
    this.onToggleHud = null;
    this.onAction = null;  // space pressed (perched takeoff etc.)

    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.stickX += e.movementX * 0.0035;
      this.stickY += e.movementY * 0.0035;
      this.stickX = THREE.MathUtils.clamp(this.stickX, -1.3, 1.3);
      this.stickY = THREE.MathUtils.clamp(this.stickY, -1.3, 1.3);
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
    });
    document.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      switch (e.code) {
        case 'Space': this.flap = true; this.onAction && this.onAction(); e.preventDefault(); break;
        case 'ShiftLeft': case 'ShiftRight': case 'KeyW': this.tuck = true; break;
        case 'KeyS': this.flare = true; break;
        case 'KeyC': this.onToggleCamera && this.onToggleCamera(); break;
        case 'KeyH': this.onToggleHud && this.onToggleHud(); break;
      }
    });
    document.addEventListener('keyup', (e) => {
      switch (e.code) {
        case 'Space': this.flap = false; break;
        case 'ShiftLeft': case 'ShiftRight': case 'KeyW': this.tuck = false; break;
        case 'KeyS': this.flare = false; break;
      }
    });
  }

  requestLock() {
    this.dom.requestPointerLock?.();
  }

  update(dt) {
    // the virtual stick re-centres slowly, like easing off a control input
    const decay = Math.min(1, 0.55 * dt);
    this.stickX -= this.stickX * decay;
    this.stickY -= this.stickY * decay;
  }
}
