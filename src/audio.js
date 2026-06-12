// The soundscape is entirely synthesised — no samples. Layers:
//  - wind: two detuned noise channels through lowpass filters, gain and
//    brightness ride airspeed; a slow random LFO makes gusts.
//  - whistle: narrow bandpass that only opens up in fast dives.
//  - wingbeats: bandpass-swept noise whooshes locked to the flap stroke.
//  - thermal shimmer: airy high noise when rising air carries you.
//  - heartbeat: two low thumps, rate climbs as strength fails.
//  - an eagle cry for the big moments.

function makeNoiseBuffer(ctx, seconds = 4) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

export class Soundscape {
  constructor() {
    this.ctx = null;
    this.started = false;
    this.heartTimer = 0;
    this.flapStrokeArmed = true;
    this.gustPhase = Math.random() * 100;
  }

  start() {
    if (this.started) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.0;
    this.master.connect(ctx.destination);
    // fade the world in
    this.master.gain.setTargetAtTime(0.9, ctx.currentTime, 2.5);

    const noise = makeNoiseBuffer(ctx);

    // ---- wind beds (L/R slightly different) ----
    this.windGains = [];
    this.windFilters = [];
    for (const pan of [-0.35, 0.35]) {
      const src = ctx.createBufferSource();
      src.buffer = noise; src.loop = true;
      src.playbackRate.value = pan < 0 ? 0.82 : 0.97;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 300; lp.Q.value = 0.4;
      const g = ctx.createGain(); g.gain.value = 0.0;
      const p = ctx.createStereoPanner(); p.pan.value = pan;
      src.connect(lp).connect(g).connect(p).connect(this.master);
      src.start();
      this.windGains.push(g);
      this.windFilters.push(lp);
    }

    // ---- dive whistle ----
    {
      const src = ctx.createBufferSource();
      src.buffer = noise; src.loop = true; src.playbackRate.value = 1.4;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 9;
      this.whistleGain = ctx.createGain(); this.whistleGain.gain.value = 0;
      src.connect(bp).connect(this.whistleGain).connect(this.master);
      src.start();
      this.whistleFilter = bp;
    }

    // ---- thermal shimmer ----
    {
      const src = ctx.createBufferSource();
      src.buffer = noise; src.loop = true; src.playbackRate.value = 1.1;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 2600;
      this.shimmerGain = ctx.createGain(); this.shimmerGain.gain.value = 0;
      src.connect(hp).connect(this.shimmerGain).connect(this.master);
      src.start();
    }

    this.noiseBuffer = noise;
    this.started = true;
  }

  // one wing whoosh
  _whoosh(power) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.8 + power * 0.3;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.1;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(220, t + 0.28);
    g.gain.setValueAtTime(0.0, t);
    g.gain.linearRampToValueAtTime(0.16 * power, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t, Math.random() * 2, 0.5);
  }

  _thump(strength) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    for (const [delay, vol] of [[0, 1.0], [0.16, 0.6]]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(58, t + delay);
      osc.frequency.exponentialRampToValueAtTime(38, t + delay + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t + delay);
      g.gain.linearRampToValueAtTime(0.5 * vol * strength, t + delay + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.22);
      osc.connect(g).connect(this.master);
      osc.start(t + delay); osc.stop(t + delay + 0.3);
    }
  }

  cry() {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(2350, t);
    osc.frequency.exponentialRampToValueAtTime(1500, t + 0.55);
    const vib = ctx.createOscillator();
    vib.frequency.value = 21;
    const vibGain = ctx.createGain(); vibGain.gain.value = 110;
    vib.connect(vibGain).connect(osc.frequency);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 2100; bp.Q.value = 2.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.065, t + 0.06);
    g.gain.setValueAtTime(0.065, t + 0.4);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.75);
    osc.connect(bp).connect(g).connect(this.master);
    osc.start(t); osc.stop(t + 0.8);
    vib.start(t); vib.stop(t + 0.8);
  }

  // called every frame
  update(dt, state) {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const V = state.speed;

    // wind
    this.gustPhase += dt * 0.35;
    const gust = 0.8 + 0.2 * (Math.sin(this.gustPhase) * Math.sin(this.gustPhase * 2.7 + 1.3));
    const windAmt = Math.min(1, (V / 60)) * gust;
    const base = state.perched ? 0.05 : 0.10;
    for (let i = 0; i < 2; i++) {
      this.windGains[i].gain.setTargetAtTime(base + windAmt * 0.55, t, 0.18);
      this.windFilters[i].frequency.setTargetAtTime(220 + V * 26 * gust, t, 0.2);
    }

    // dive whistle above ~38 m/s
    const dive = Math.max(0, (V - 38) / 35);
    this.whistleGain.gain.setTargetAtTime(dive * dive * 0.10, t, 0.25);
    this.whistleFilter.frequency.setTargetAtTime(1500 + V * 14, t, 0.25);

    // thermal shimmer when the air lifts you
    const lift = Math.max(0, state.airLift);
    this.shimmerGain.gain.setTargetAtTime(Math.min(lift / 7, 1) * 0.045, t, 0.5);

    // wingbeat whooshes locked to the downstroke
    if (state.flapping) {
      const stroke = Math.sin(state.flapPhase - 1.4);
      if (stroke > 0 && this.flapStrokeArmed) {
        this._whoosh(0.7 + 0.3 * Math.random());
        this.flapStrokeArmed = false;
      } else if (stroke < -0.2) {
        this.flapStrokeArmed = true;
      }
    }

    // heartbeat under critical strength
    if (state.heartbeat > 0.01) {
      this.heartTimer -= dt;
      if (this.heartTimer <= 0) {
        this._thump(Math.min(1, 0.4 + state.heartbeat));
        this.heartTimer = THREE_LERP(1.15, 0.5, state.heartbeat);
      }
    } else {
      this.heartTimer = 0;
    }
  }
}

function THREE_LERP(a, b, k) { return a + (b - a) * Math.min(Math.max(k, 0), 1); }
