// Camera rig. First person: you sit in the eagle's skull — the horizon banks
// a little less than the body does (raptors stabilise their heads), the view
// bobs with the wingbeat, and FOV breathes with airspeed. Third person: a
// soft chase camera to admire the bird.

import * as THREE from 'three';

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'fp'; // 'fp' | 'tp'
    this.baseFov = 68;

    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._pos = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._smoothPos = new THREE.Vector3();
    this._smoothQuat = new THREE.Quaternion();
    this._look = new THREE.Vector3();
    this._initialized = false;
    this.shake = 0;
  }

  toggle() {
    this.mode = this.mode === 'fp' ? 'tp' : 'fp';
    this._initialized = false;
    return this.mode;
  }

  update(dt, physics, model, time) {
    const speedN = THREE.MathUtils.clamp(physics.V / 70, 0, 1);

    if (this.mode === 'fp') {
      // orientation: yaw/pitch full, bank attenuated (head stabilisation)
      this._euler.set(
        physics.pitch * 0.92,
        physics.yaw,
        physics.bank * 0.62
      );
      this._quat.setFromEuler(this._euler);

      // wingbeat bob + dive trembling
      const bob = (model.bobOffset || 0) * 0.8;
      const tremble = this.shake + speedN * speedN * 0.012;
      model.eyeAnchor.getWorldPosition(this._pos);
      this._pos.y += bob;
      this._pos.x += (Math.random() - 0.5) * tremble;
      this._pos.y += (Math.random() - 0.5) * tremble;
      this._pos.z += (Math.random() - 0.5) * tremble;

      if (!this._initialized) {
        this._smoothPos.copy(this._pos);
        this._smoothQuat.copy(this._quat);
        this._initialized = true;
      }
      this._smoothPos.lerp(this._pos, Math.min(1, 30 * dt));
      this._smoothQuat.slerp(this._quat, Math.min(1, 14 * dt));
      this.camera.position.copy(this._smoothPos);
      this.camera.quaternion.copy(this._smoothQuat);

      const fovT = this.baseFov + 17 * speedN + physics.flare * -4;
      this.camera.fov += (fovT - this.camera.fov) * Math.min(1, 5 * dt);
    } else {
      // chase camera
      physics.forward(this._fwd);
      const dist = 5.2 + speedN * 2.5;
      this._pos.copy(physics.pos)
        .addScaledVector(this._fwd, -dist)
        .addScaledVector(this._up, 1.5 + speedN * 0.5);
      if (!this._initialized) {
        this._smoothPos.copy(this._pos);
        this._look.copy(physics.pos);
        this._initialized = true;
      }
      this._smoothPos.lerp(this._pos, Math.min(1, 3.5 * dt));
      this._look.lerp(this._target.copy(physics.pos).addScaledVector(this._fwd, 6), Math.min(1, 8 * dt));
      this.camera.position.copy(this._smoothPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this._look);
      // roll a touch with the bank for drama
      this.camera.rotateZ(physics.bank * 0.18);

      const fovT = 60 + 10 * speedN;
      this.camera.fov += (fovT - this.camera.fov) * Math.min(1, 5 * dt);
    }

    this.shake = Math.max(0, this.shake - dt * 0.06);
    this.camera.updateProjectionMatrix();
  }
}
