'use strict';

/**
 * modules-ext.js
 * Expansion Eurorack DSP Modules (strictly separated from DOM & SVG logic):
 *  - NoiseShModule          (White/Pink Noise + Clocked Sample & Hold + Slew Limiter)
 *  - EuclideanModule        (Bjorklund Polyrhythmic Trigger Sequencer + Clock Divider)
 *  - TuringQuantModule      (Probabilistic Shift-Register + Musical Scale Quantizer)
 *  - DrumVoiceModule        (Dual Analog 808/909 Kick + Snare/Hi-Hat Synth)
 *  - GranularShimmerModule  (Clouds-Style Modulated Stereo Cloud Diffuser + Freeze)
 *  - MidiCvModule           (Web MIDI API + Playable Keyboard Mono-Priority CV Converter)
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});
  const { SynthModule, DSP, MODULE_CATALOG } = Eurorack;

  // ---------------------------------------------------------------------------
  // 11. NOISE, SAMPLE & HOLD + SLEW LIMITER
  // ---------------------------------------------------------------------------
  class NoiseShModule extends SynthModule {
    constructor(engine, id, title = 'NOISE / S&H') {
      super(engine, id, 'noise_sh', title);

      this.params = {
        range: 0.78,   // 0..1 output attenuation of S&H voltage
        slew: 0.025    // 0..0.40 s slew limiter (portamento)
      };

      // Looping White Noise generator
      this.whiteSrc = this.ctx.createBufferSource();
      this.whiteSrc.buffer = this.engine.whiteNoiseBuffer;
      this.whiteSrc.loop = true;
      this.whiteOut = this.ctx.createGain();
      this.whiteOut.gain.value = 0.75;
      this.whiteSrc.connect(this.whiteOut);
      this.whiteSrc.start();

      // Looping Pink Noise generator
      this.pinkSrc = this.ctx.createBufferSource();
      this.pinkSrc.buffer = this.engine.pinkNoiseBuffer;
      this.pinkSrc.loop = true;
      this.pinkOut = this.ctx.createGain();
      this.pinkOut.gain.value = 0.85;
      this.pinkSrc.connect(this.pinkOut);
      this.pinkSrc.start();

      // External Sample Input (normalled to random noise when unpatched)
      this.sampleIn = this.ctx.createGain();
      this.sampleAnalyser = this.ctx.createAnalyser();
      this.sampleAnalyser.fftSize = 64;
      this._sampleBuf = new Float32Array(64);
      this.sampleIn.connect(this.sampleAnalyser);

      // Held CV Voltage Output (via ConstantSourceNode + Slew)
      this.shSource = this.ctx.createConstantSource();
      this.shSource.offset.value = 0.0;
      this.shOut = this.ctx.createGain();
      this.shOut.gain.value = 1.0;
      this.shSource.connect(this.shOut);
      this.shSource.start();

      this._lastHeldVal = 0;
      this._trigFlashUntil = 0;

      this.registerPort({
        key: 'trig_in',
        label: 'TRIG IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.triggerSample(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'sample_in',
        label: 'SAMPLE IN',
        direction: 'in',
        signalType: 'audio',
        node: this.sampleIn
      });
      this.registerPort({
        key: 'white_out',
        label: 'WHITE',
        direction: 'out',
        signalType: 'audio',
        node: this.whiteOut
      });
      this.registerPort({
        key: 'pink_out',
        label: 'PINK',
        direction: 'out',
        signalType: 'audio',
        node: this.pinkOut
      });
      this.registerPort({
        key: 'sh_out',
        label: 'S&H CV',
        direction: 'out',
        signalType: 'audio',
        node: this.shOut
      });
    }

    triggerSample(time) {
      if (this._destroyed || !this.ctx) return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const hasExternal = this.engine.getPortConnections(this.getPortId('sample_in')).length > 0;

      let raw = Math.random() * 2 - 1;
      if (hasExternal) {
        this.sampleAnalyser.getFloatTimeDomainData(this._sampleBuf);
        raw = DSP.clamp(this._sampleBuf[0], -1.5, 1.5);
      }

      const scaled = raw * DSP.clamp(this.params.range, 0, 1);
      const slewSec = DSP.clamp(this.params.slew, 0, 0.45);
      const param = this.shSource.offset;

      DSP.anchorParam(param, t);
      if (slewSec <= 0.004) {
        param.setValueAtTime(scaled, t);
      } else {
        param.setTargetAtTime(scaled, t, slewSec / 3.2);
      }

      this._lastHeldVal = scaled;
      this._trigFlashUntil = performance.now() + 95;
    }

    getVisualState() {
      return {
        value: this._lastHeldVal,
        trigFlash: performance.now() < this._trigFlashUntil
      };
    }

    destroy() {
      try {
        this.whiteSrc.stop();
        this.pinkSrc.stop();
        this.shSource.stop();
        this.whiteSrc.disconnect();
        this.pinkSrc.disconnect();
        this.whiteOut.disconnect();
        this.pinkOut.disconnect();
        this.sampleIn.disconnect();
        this.sampleAnalyser.disconnect();
        this.shSource.disconnect();
        this.shOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 12. EUCLIDEAN RHYTHM GENERATOR & CLOCK DIVIDER
  // ---------------------------------------------------------------------------
  class EuclideanModule extends SynthModule {
    constructor(engine, id, title = 'EUCLID / DIV') {
      super(engine, id, 'euclid', title);

      this.params = {
        steps: 16,
        hits: 5,
        rotate: 0,
        divider: 4,          // 2 | 3 | 4 | 8
        internalClock: false,
        bpm: 128
      };

      this._pattern = DSP.bjorklund(16, 5, 0);
      this._stepIdx = -1;
      this._divCount = 0;
      this._visualQueue = [];
      this._displayStep = 0;
      this._hitFlashUntil = 0;
      this._divFlashUntil = 0;

      // Optional standalone internal clock lookahead
      this._timerId = null;
      this._nextClkTime = 0;

      this.registerPort({
        key: 'clk_in',
        label: 'CLK IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this._onClockPulse(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'reset_in',
        label: 'RESET IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: () => {
            this._stepIdx = -1;
            this._divCount = 0;
          },
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'euclid_out',
        label: 'EUCLID',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'inv_out',
        label: 'INV OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'div_out',
        label: 'DIV OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });

      this._onPowerChange = (powered) => {
        if (!powered && this.params.internalClock) {
          this.setParam('internalClock', false);
        }
      };
      this.engine.on('powerChange', this._onPowerChange);
    }

    _rebuildPattern() {
      const steps = DSP.clamp(Math.round(this.params.steps), 1, 16);
      const hits = DSP.clamp(Math.round(this.params.hits), 0, steps);
      const rot = DSP.clamp(Math.round(this.params.rotate), 0, 15);
      this._pattern = DSP.bjorklund(steps, hits, rot);
    }

    _applyParam(key, value) {
      if (key === 'steps' || key === 'hits' || key === 'rotate') {
        this._rebuildPattern();
      } else if (key === 'internalClock') {
        if (value) this._startInternalClock();
        else this._stopInternalClock();
      }
    }

    _startInternalClock() {
      if (this._timerId !== null) return;
      this._stepIdx = -1;
      this._divCount = 0;
      this._nextClkTime = this.ctx.currentTime + 0.03;
      this._timerId = setInterval(() => {
        if (!this.params.internalClock || this._destroyed || this.ctx.state !== 'running') return;
        const horizon = this.ctx.currentTime + 0.11;
        if (this._nextClkTime < this.ctx.currentTime - 0.2) {
          this._nextClkTime = this.ctx.currentTime + 0.02;
        }
        const stepDur = 60.0 / DSP.clamp(this.params.bpm, 40, 240) * 0.25;
        while (this._nextClkTime < horizon) {
          this._onClockPulse(this._nextClkTime);
          this._nextClkTime += stepDur;
        }
      }, 25);
    }

    _stopInternalClock() {
      if (this._timerId !== null) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
      this._visualQueue = [];
    }

    _onClockPulse(time) {
      if (this._destroyed || !this.ctx) return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const len = this._pattern.length || 1;
      this._stepIdx = (this._stepIdx + 1) % len;
      const isHit = Boolean(this._pattern[this._stepIdx]);

      const gateDur = 0.055;
      if (isHit) {
        this.engine.gateBus.triggerGate(this.getPortId('euclid_out'), t, gateDur);
      } else {
        this.engine.gateBus.triggerGate(this.getPortId('inv_out'), t, gateDur);
      }

      const div = Math.max(1, Math.round(this.params.divider || 4));
      const isDiv = (this._divCount % div) === 0;
      this._divCount = (this._divCount + 1) % 1024;
      if (isDiv) {
        this.engine.gateBus.triggerGate(this.getPortId('div_out'), t, 0.045);
      }

      this._visualQueue.push({ step: this._stepIdx, time: t, isHit, isDiv });
    }

    getPattern() {
      return this._pattern;
    }

    getVisualState() {
      const now = this.ctx ? this.ctx.currentTime : 0;
      while (this._visualQueue.length > 0 && this._visualQueue[0].time <= now) {
        const ev = this._visualQueue.shift();
        this._displayStep = ev.step;
        if (ev.isHit) this._hitFlashUntil = performance.now() + 90;
        if (ev.isDiv) this._divFlashUntil = performance.now() + 90;
      }
      return {
        pattern: this._pattern,
        currentStep: this._displayStep,
        hitHigh: performance.now() < this._hitFlashUntil,
        divHigh: performance.now() < this._divFlashUntil
      };
    }

    destroy() {
      this._stopInternalClock();
      this.engine.off('powerChange', this._onPowerChange);
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 13. TURING MACHINE & MUSICAL SCALE QUANTIZER
  // ---------------------------------------------------------------------------
  class TuringQuantModule extends SynthModule {
    constructor(engine, id, title = 'TURING / QUANT') {
      super(engine, id, 'turing', title);

      this.params = {
        lock: 0.82,      // 0 = pure random, 0.5..0.9 = slow evolution, 1.0 = locked loop
        length: 8,       // 2..16 shift register length
        range: 1.5,      // 0.5..3.0 octaves
        scale: 'minor',  // minor | penta | phryg | dorian | major | chrom
        root: 0          // 0..11 (C..B)
      };

      // 16-bit shift register initialized with a musical seed
      this.bits = [1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0];
      this._lastMidi = 48;
      this._visualQueue = [];
      this._displayBits = [...this.bits];
      this._displayMidi = 48;
      this._pulseUntil = 0;

      this.pitchSource = this.ctx.createConstantSource();
      this.pitchSource.offset.value = DSP.midiToVolts(48);
      this.pitchOut = this.ctx.createGain();
      this.pitchOut.gain.value = 1.0;
      this.pitchSource.connect(this.pitchOut);
      this.pitchSource.start();

      this.registerPort({
        key: 'clk_in',
        label: 'CLK IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.stepClock(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'pitch_out',
        label: 'QUANT CV',
        direction: 'out',
        signalType: 'audio',
        node: this.pitchOut
      });
      this.registerPort({
        key: 'gate_out',
        label: 'GATE OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'pulse_out',
        label: 'BIT GATE',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
    }

    randomizeRegister() {
      for (let i = 0; i < 16; i++) {
        this.bits[i] = Math.random() < 0.5 ? 1 : 0;
      }
      this._displayBits = [...this.bits];
    }

    stepClock(time) {
      if (this._destroyed || !this.ctx) return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const len = DSP.clamp(Math.round(this.params.length || 8), 2, 16);
      const lock = DSP.clamp(this.params.lock, 0, 1);

      // Shift register rotation with probability-controlled bit flip
      const outgoing = this.bits[len - 1];
      const flipProb = (1 - lock) * 0.5;
      const incoming = Math.random() < flipProb ? (outgoing ^ 1) : outgoing;

      for (let i = len - 1; i > 0; i--) {
        this.bits[i] = this.bits[i - 1];
      }
      this.bits[0] = incoming;

      // Convert top 8 register bits into 0..1 normalized pitch
      let byteVal = 0;
      for (let b = 0; b < 8; b++) {
        byteVal = (byteVal << 1) | (this.bits[b] ? 1 : 0);
      }
      const norm = byteVal / 255;
      const baseMidi = 36 + Math.round(this.params.root || 0);
      const rawMidi = baseMidi + norm * (DSP.clamp(this.params.range, 0.5, 3.0) * 12);
      const qMidi = DSP.quantizeMidi(rawMidi, this.params.scale, Math.round(this.params.root || 0));

      const volts = DSP.midiToVolts(qMidi);
      this.pitchSource.offset.setValueAtTime(volts, Math.max(0, t - 0.0005));
      this._lastMidi = qMidi;

      // Emit standard step gate + probabilistic bit-0 pulse gate
      this.engine.gateBus.triggerGate(this.getPortId('gate_out'), t, 0.09);
      if (this.bits[0] === 1) {
        this.engine.gateBus.triggerGate(this.getPortId('pulse_out'), t, 0.085);
      }

      this._visualQueue.push({
        time: t,
        bits: [...this.bits],
        midi: qMidi,
        bit0: this.bits[0] === 1
      });
    }

    getVisualState() {
      const now = this.ctx ? this.ctx.currentTime : 0;
      while (this._visualQueue.length > 0 && this._visualQueue[0].time <= now) {
        const ev = this._visualQueue.shift();
        this._displayBits = ev.bits;
        this._displayMidi = ev.midi;
        if (ev.bit0) this._pulseUntil = performance.now() + 90;
      }
      return {
        bits: this._displayBits,
        length: DSP.clamp(Math.round(this.params.length || 8), 2, 16),
        noteName: DSP.midiToNoteName(this._displayMidi),
        pulseHigh: performance.now() < this._pulseUntil
      };
    }

    destroy() {
      try {
        this.pitchSource.stop();
        this.pitchSource.disconnect();
        this.pitchOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 14. DUAL ANALOG DRUM VOICE (808/909 KICK + SNARE / HI-HAT)
  // ---------------------------------------------------------------------------
  class DrumVoiceModule extends SynthModule {
    constructor(engine, id, title = 'DRUM VOICE') {
      super(engine, id, 'drum', title);

      this.params = {
        kickTune: 52,      // 36..92 Hz
        kickDecay: 0.34,   // 0.06..0.85 s
        kickPunch: 0.78,   // 0..1 pitch envelope punch
        percMode: 'hat',   // 'snare' | 'hat'
        percTone: 4200,    // 500..10000 Hz
        percDecay: 0.11    // 0.025..0.42 s
      };

      this.kickOut = this.ctx.createGain();
      this.kickOut.gain.value = 0.92;
      this.percOut = this.ctx.createGain();
      this.percOut.gain.value = 0.82;
      this.mixOut = this.ctx.createGain();
      this.mixOut.gain.value = 0.85;

      // Warm analog saturation on kick sum
      this.kickShaper = this.ctx.createWaveShaper();
      this.kickShaper.curve = DSP.createSoftClipCurve(2048);
      this.kickShaper.connect(this.kickOut);
      this.kickOut.connect(this.mixOut);
      this.percOut.connect(this.mixOut);

      this._kickFlashUntil = 0;
      this._percFlashUntil = 0;

      this.registerPort({
        key: 'kick_in',
        label: 'KICK TRIG',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.triggerKick(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'perc_in',
        label: 'PERC TRIG',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.triggerPerc(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({
        key: 'kick_out',
        label: 'KICK OUT',
        direction: 'out',
        signalType: 'audio',
        node: this.kickOut
      });
      this.registerPort({
        key: 'perc_out',
        label: 'PERC OUT',
        direction: 'out',
        signalType: 'audio',
        node: this.percOut
      });
      this.registerPort({
        key: 'mix_out',
        label: 'DRUM MIX',
        direction: 'out',
        signalType: 'audio',
        node: this.mixOut
      });
    }

    triggerKick(time) {
      if (this._destroyed || !this.ctx || this.ctx.state !== 'running') return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const tune = DSP.clamp(this.params.kickTune, 36, 92);
      const decay = DSP.clamp(this.params.kickDecay, 0.06, 0.85);
      const punch = DSP.clamp(this.params.kickPunch, 0, 1);

      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      const startFreq = tune * (1 + punch * 4.8);
      osc.frequency.setValueAtTime(startFreq, t);
      osc.frequency.exponentialRampToValueAtTime(tune, t + 0.036 + punch * 0.014);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(1.05, t + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0008, t + decay);

      osc.connect(env);
      env.connect(this.kickShaper);
      osc.start(t);
      osc.stop(t + decay + 0.03);
      osc.onended = () => {
        try {
          osc.disconnect();
          env.disconnect();
        } catch (_e) {}
      };

      // Subtle beater click transient when punch > 0.2
      if (punch > 0.2) {
        const clickSrc = this.ctx.createBufferSource();
        clickSrc.buffer = this.engine.whiteNoiseBuffer;
        const clickHp = this.ctx.createBiquadFilter();
        clickHp.type = 'bandpass';
        clickHp.frequency.value = 1800;
        const clickEnv = this.ctx.createGain();
        clickEnv.gain.setValueAtTime(punch * 0.35, t);
        clickEnv.gain.exponentialRampToValueAtTime(0.0005, t + 0.012);

        clickSrc.connect(clickHp);
        clickHp.connect(clickEnv);
        clickEnv.connect(this.kickShaper);
        clickSrc.start(t, Math.random() * 2.0, 0.02);
        clickSrc.onended = () => {
          try {
            clickSrc.disconnect();
            clickHp.disconnect();
            clickEnv.disconnect();
          } catch (_e) {}
        };
      }

      const delayMs = Math.max(0, (t - this.ctx.currentTime) * 1000);
      setTimeout(() => {
        this._kickFlashUntil = performance.now() + 95;
      }, delayMs);
    }

    triggerPerc(time) {
      if (this._destroyed || !this.ctx || this.ctx.state !== 'running') return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const tone = DSP.clamp(this.params.percTone, 500, 10000);
      const decay = DSP.clamp(this.params.percDecay, 0.025, 0.45);
      const isSnare = this.params.percMode === 'snare';

      // Filtered noise burst
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = this.engine.whiteNoiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      filt.type = isSnare ? 'bandpass' : 'highpass';
      filt.frequency.value = isSnare ? DSP.clamp(tone * 0.55, 600, 5000) : DSP.clamp(tone, 2400, 10000);
      filt.Q.value = isSnare ? 1.2 : 1.8;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(isSnare ? 0.78 : 0.65, t + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0008, t + decay);

      noiseSrc.connect(filt);
      filt.connect(env);
      env.connect(this.percOut);
      noiseSrc.start(t, Math.random() * 2.0, decay + 0.04);
      noiseSrc.onended = () => {
        try {
          noiseSrc.disconnect();
          filt.disconnect();
          env.disconnect();
        } catch (_e) {}
      };

      // Tonal resonant drum body for Snare mode
      if (isSnare) {
        const bodyOsc = this.ctx.createOscillator();
        bodyOsc.type = 'triangle';
        bodyOsc.frequency.setValueAtTime(220, t);
        bodyOsc.frequency.exponentialRampToValueAtTime(145, t + 0.055);

        const bodyEnv = this.ctx.createGain();
        bodyEnv.gain.setValueAtTime(0.65, t);
        bodyEnv.gain.exponentialRampToValueAtTime(0.0008, t + Math.min(0.18, decay * 0.9));

        bodyOsc.connect(bodyEnv);
        bodyEnv.connect(this.percOut);
        bodyOsc.start(t);
        bodyOsc.stop(t + 0.2);
        bodyOsc.onended = () => {
          try {
            bodyOsc.disconnect();
            bodyEnv.disconnect();
          } catch (_e) {}
        };
      }

      const delayMs = Math.max(0, (t - this.ctx.currentTime) * 1000);
      setTimeout(() => {
        this._percFlashUntil = performance.now() + 90;
      }, delayMs);
    }

    getVisualState() {
      return {
        kickFlash: performance.now() < this._kickFlashUntil,
        percFlash: performance.now() < this._percFlashUntil
      };
    }

    destroy() {
      try {
        this.kickShaper.disconnect();
        this.kickOut.disconnect();
        this.percOut.disconnect();
        this.mixOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 15. GRANULAR / CLOUD SHIMMER FX (Clouds-Style Diffuser + Freeze)
  // ---------------------------------------------------------------------------
  class GranularShimmerModule extends SynthModule {
    constructor(engine, id, title = 'CLOUD SHIMMER') {
      super(engine, id, 'shimmer', title);

      this.params = {
        size: 0.34,      // 0.06..0.68 s cloud grain diffuser time
        shimmer: 0.56,   // 0..0.84 shimmer feedback + harmonic bloom
        density: 0.62,   // 0..1 modulation depth / stereo spread
        dryWet: 0.55,    // 0..1 equal-power blend
        freeze: false    // latching infinite ambient cloud freeze
      };

      this.audioIn = this.ctx.createGain();
      this.dryGain = this.ctx.createGain();
      this.inputGate = this.ctx.createGain();
      this.inputGate.gain.value = 1.0;

      // Dual quadrature-modulated stereo cloud delay taps
      this.cloudL = this.ctx.createDelay(1.2);
      this.cloudR = this.ctx.createDelay(1.2);

      // Slow quadrature pitch-drift LFOs for shimmering micro-pitch diffusion
      this.modLfoL = this.ctx.createOscillator();
      this.modLfoL.type = 'sine';
      this.modLfoL.frequency.value = 0.37;
      this.modDepthL = this.ctx.createGain();

      this.modLfoR = this.ctx.createOscillator();
      this.modLfoR.type = 'triangle';
      this.modLfoR.frequency.value = 0.53;
      this.modDepthR = this.ctx.createGain();

      this.modLfoL.connect(this.modDepthL);
      this.modDepthL.connect(this.cloudL.delayTime);
      this.modLfoR.connect(this.modDepthR);
      this.modDepthR.connect(this.cloudR.delayTime);
      this.modLfoL.start();
      this.modLfoR.start();

      // Shimmer harmonic air shelf + gentle soft saturation inside feedback cloud
      this.airShelfL = this.ctx.createBiquadFilter();
      this.airShelfL.type = 'highshelf';
      this.airShelfL.frequency.value = 2200;
      this.airShelfL.gain.value = 4.5;

      this.airShelfR = this.ctx.createBiquadFilter();
      this.airShelfR.type = 'highshelf';
      this.airShelfR.frequency.value = 2600;
      this.airShelfR.gain.value = 4.5;

      this.dampFilterL = this.ctx.createBiquadFilter();
      this.dampFilterL.type = 'lowpass';
      this.dampFilterL.frequency.value = 5600;

      this.dampFilterR = this.ctx.createBiquadFilter();
      this.dampFilterR.type = 'lowpass';
      this.dampFilterR.frequency.value = 5100;

      this.cloudLimiterL = this.ctx.createWaveShaper();
      this.cloudLimiterL.curve = DSP.createSoftClipCurve(2048);
      this.cloudLimiterR = this.ctx.createWaveShaper();
      this.cloudLimiterR.curve = DSP.createSoftClipCurve(2048);

      this.fbLToR = this.ctx.createGain();
      this.fbRToL = this.ctx.createGain();

      // Stereo hall diffuser convolver
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this.engine.sharedReverbImpulse;
      this.convGain = this.ctx.createGain();

      this.merger = this.ctx.createChannelMerger(2);
      this.wetGain = this.ctx.createGain();
      this.audioOut = this.ctx.createGain();
      this.audioOut.channelCount = 2;
      this.audioOut.channelCountMode = 'explicit';

      // Wiring: Dry
      this.audioIn.connect(this.dryGain);
      this.dryGain.connect(this.audioOut);

      // Wiring: Stable Cross-Coupled Modulated Stereo Cloud Loop (shelves outside loop!)
      this.audioIn.connect(this.inputGate);
      this.inputGate.connect(this.cloudL);
      this.inputGate.connect(this.cloudR);

      // Output taps with crystalline air shelves (outside feedback loop for guaranteed stability)
      this.cloudL.connect(this.airShelfL);
      this.airShelfL.connect(this.merger, 0, 0);

      this.cloudR.connect(this.airShelfR);
      this.airShelfR.connect(this.merger, 0, 1);

      // Damped soft-limited cross-feedback loop
      this.cloudL.connect(this.dampFilterL);
      this.dampFilterL.connect(this.fbLToR);
      this.fbLToR.connect(this.cloudLimiterL);
      this.cloudLimiterL.connect(this.cloudR);

      this.cloudR.connect(this.dampFilterR);
      this.dampFilterR.connect(this.fbRToL);
      this.fbRToL.connect(this.cloudLimiterR);
      this.cloudLimiterR.connect(this.cloudL);

      // Feed cloud into lush stereo convolver tail
      this.merger.connect(this.convolver);
      this.convolver.connect(this.convGain);
      this.merger.connect(this.wetGain);
      this.convGain.connect(this.wetGain);
      this.wetGain.connect(this.audioOut);

      this._syncCloudParams();

      this.registerPort({
        key: 'audio_in',
        label: 'AUDIO IN',
        direction: 'in',
        signalType: 'audio',
        node: this.audioIn
      });
      this.registerPort({
        key: 'freeze_cv',
        label: 'FREEZE CV',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: () => this.setParam('freeze', true),
          onGateOff: () => this.setParam('freeze', false)
        }
      });
      this.registerPort({
        key: 'audio_out',
        label: 'CLOUD OUT',
        direction: 'out',
        signalType: 'audio',
        node: this.audioOut
      });
    }

    _syncCloudParams() {
      const sz = DSP.clamp(this.params.size, 0.06, 0.68);
      const shim = DSP.clamp(this.params.shimmer, 0, 0.84);
      const dens = DSP.clamp(this.params.density, 0, 1);
      const dw = DSP.clamp(this.params.dryWet, 0, 1);
      const frozen = Boolean(this.params.freeze);

      this._smoothSet(this.cloudL.delayTime, sz, 0.04);
      this._smoothSet(this.cloudR.delayTime, sz * 1.31, 0.04);

      // Shimmer pitch modulation depth
      const modAmt = 0.002 + dens * 0.014;
      this._smoothSet(this.modDepthL.gain, modAmt, 0.03);
      this._smoothSet(this.modDepthR.gain, modAmt * 1.25, 0.03);

      // Freeze cuts new input and maximizes recirculating cloud loop safely through soft-clipper
      this._smoothSet(this.inputGate.gain, frozen ? 0.0 : 1.0, 0.025);
      const loopFb = frozen ? 0.965 : (0.20 + shim * 0.58);
      this._smoothSet(this.fbLToR.gain, loopFb, 0.025);
      this._smoothSet(this.fbRToL.gain, loopFb, 0.025);

      this._smoothSet(this.airShelfL.gain, 1.5 + shim * 6.0, 0.03);
      this._smoothSet(this.airShelfR.gain, 1.5 + shim * 6.0, 0.03);
      this._smoothSet(this.convGain.gain, 0.25 + dens * 0.85, 0.025);

      this._smoothSet(this.dryGain.gain, Math.cos(dw * Math.PI * 0.5), 0.015);
      this._smoothSet(this.wetGain.gain, Math.sin(dw * Math.PI * 0.5) * 0.88, 0.015);
    }

    _applyParam() {
      this._syncCloudParams();
    }

    destroy() {
      try {
        this.modLfoL.stop();
        this.modLfoR.stop();
        this.modLfoL.disconnect();
        this.modLfoR.disconnect();
        this.modDepthL.disconnect();
        this.modDepthR.disconnect();
        this.audioIn.disconnect();
        this.dryGain.disconnect();
        this.inputGate.disconnect();
        this.cloudL.disconnect();
        this.cloudR.disconnect();
        this.airShelfL.disconnect();
        this.airShelfR.disconnect();
        this.dampFilterL.disconnect();
        this.dampFilterR.disconnect();
        this.cloudLimiterL.disconnect();
        this.cloudLimiterR.disconnect();
        this.fbLToR.disconnect();
        this.fbRToL.disconnect();
        this.convolver.disconnect();
        this.convGain.disconnect();
        this.merger.disconnect();
        this.wetGain.disconnect();
        this.audioOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 16. MIDI-TO-CV & KEYBOARD MODULE (Web MIDI API + Playable Keys)
  // ---------------------------------------------------------------------------
  class MidiCvModule extends SynthModule {
    constructor(engine, id, title = 'MIDI / KEY CV') {
      super(engine, id, 'midi_cv', title);

      this.params = {
        octave: 3,       // 1..5 (base C octave for PC/Mini keyboard)
        glide: 0.015,    // 0..0.25 s mono portamento
        modWheel: 0.0    // 0..1 manual / CC1 mod CV
      };

      this.pitchSource = this.ctx.createConstantSource();
      this.pitchSource.offset.value = DSP.midiToVolts(48);
      this.pitchOut = this.ctx.createGain();
      this.pitchSource.connect(this.pitchOut);
      this.pitchSource.start();

      this.velSource = this.ctx.createConstantSource();
      this.velSource.offset.value = 0.85;
      this.velOut = this.ctx.createGain();
      this.velSource.connect(this.velOut);
      this.velSource.start();

      this.modSource = this.ctx.createConstantSource();
      this.modSource.offset.value = 0.0;
      this.modOut = this.ctx.createGain();
      this.modSource.connect(this.modOut);
      this.modSource.start();

      // Mono Last-Note-Priority stack
      this._heldNotes = [];
      this._bendSemitones = 0;
      this._lastMidi = 48;
      this._midiAccess = null;
      this._midiStatus = 'Bereit (PC-Tasten A–K)';
      this._midiActivityUntil = 0;
      this._midiStatusListeners = new Set();

      this.registerPort({
        key: 'pitch_out',
        label: 'PITCH CV',
        direction: 'out',
        signalType: 'audio',
        node: this.pitchOut
      });
      this.registerPort({
        key: 'gate_out',
        label: 'GATE OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'vel_out',
        label: 'VEL CV',
        direction: 'out',
        signalType: 'audio',
        node: this.velOut
      });
      this.registerPort({
        key: 'mod_out',
        label: 'MOD CV',
        direction: 'out',
        signalType: 'audio',
        node: this.modOut
      });
    }

    onMidiStatusChange(fn) {
      this._midiStatusListeners.add(fn);
    }

    _notifyMidiStatus(text) {
      this._midiStatus = text;
      for (const fn of this._midiStatusListeners) fn(text);
    }

    async connectWebMidi() {
      if (!navigator.requestMIDIAccess) {
        this._notifyMidiStatus('Kein Web MIDI (PC-Tasten aktiv)');
        return false;
      }
      try {
        this._midiAccess = await navigator.requestMIDIAccess();
        const bindInputs = () => {
          let count = 0;
          for (const input of this._midiAccess.inputs.values()) {
            input.onmidimessage = (ev) => this._handleMidiMessage(ev);
            count++;
          }
          this._notifyMidiStatus(count > 0 ? `MIDI OK (${count} Gerät${count > 1 ? 'e' : ''})` : 'Kein MIDI-Gerät (A–K aktiv)');
        };
        bindInputs();
        this._midiAccess.onstatechange = bindInputs;
        return true;
      } catch (_err) {
        this._notifyMidiStatus('MIDI verweigert (A–K aktiv)');
        return false;
      }
    }

    _handleMidiMessage(ev) {
      const [status, d1, d2] = ev.data;
      const cmd = status & 0xf0;
      this._midiActivityUntil = performance.now() + 100;

      if (cmd === 0x90 && d2 > 0) {
        this.noteOn(d1, d2 / 127);
      } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
        this.noteOff(d1);
      } else if (cmd === 0xb0 && d1 === 1) {
        // CC1 Modwheel
        this.setParam('modWheel', d2 / 127);
      } else if (cmd === 0xe0) {
        // Pitch Bend (±2 semitones)
        const val = ((d2 << 7) | d1) - 8192;
        this._bendSemitones = (val / 8192) * 2.0;
        this._updatePitchOutput(true);
      }
    }

    noteOn(midiNote, velocity = 0.85) {
      if (this._destroyed || !this.ctx) return;
      const wasHeld = this._heldNotes.length > 0;
      this._heldNotes = this._heldNotes.filter((n) => n !== midiNote);
      this._heldNotes.push(midiNote);
      this._lastMidi = midiNote;
      this._midiActivityUntil = performance.now() + 110;

      const t = this.ctx.currentTime;
      this._smoothSet(this.velSource.offset, DSP.clamp(velocity, 0.05, 1.0), 0.004);
      this._updatePitchOutput(wasHeld);

      if (!wasHeld) {
        this.engine.gateBus.emitGateOn(this.getPortId('gate_out'), t);
      }
    }

    noteOff(midiNote) {
      if (this._destroyed || !this.ctx) return;
      this._heldNotes = this._heldNotes.filter((n) => n !== midiNote);
      const t = this.ctx.currentTime;

      if (this._heldNotes.length > 0) {
        this._lastMidi = this._heldNotes[this._heldNotes.length - 1];
        this._updatePitchOutput(true);
      } else {
        this.engine.gateBus.emitGateOff(this.getPortId('gate_out'), t);
      }
    }

    releaseAllNotes() {
      if (this._heldNotes.length === 0) return;
      this._heldNotes = [];
      if (this.ctx) {
        this.engine.gateBus.emitGateOff(this.getPortId('gate_out'), this.ctx.currentTime);
      }
    }

    _updatePitchOutput(allowGlide) {
      const targetVolts = DSP.midiToVolts(this._lastMidi + this._bendSemitones);
      const t = this.ctx.currentTime;
      const glide = DSP.clamp(this.params.glide, 0, 0.25);
      const param = this.pitchSource.offset;

      DSP.anchorParam(param, t);
      if (allowGlide && glide > 0.003) {
        param.setTargetAtTime(targetVolts, t, glide / 3.4);
      } else {
        param.setValueAtTime(targetVolts, t);
      }
    }

    _applyParam(key, value) {
      if (key === 'modWheel') {
        this._smoothSet(this.modSource.offset, DSP.clamp(value, 0, 1), 0.012);
      }
    }

    getVisualState() {
      return {
        heldNotes: this._heldNotes,
        activeNoteName: DSP.midiToNoteName(this._lastMidi),
        gateHigh: this._heldNotes.length > 0,
        midiFlash: performance.now() < this._midiActivityUntil,
        statusText: this._midiStatus
      };
    }

    destroy() {
      this.releaseAllNotes();
      if (this._midiAccess) {
        for (const input of this._midiAccess.inputs.values()) {
          input.onmidimessage = null;
        }
      }
      try {
        this.pitchSource.stop();
        this.velSource.stop();
        this.modSource.stop();
        this.pitchSource.disconnect();
        this.velSource.disconnect();
        this.modSource.disconnect();
        this.pitchOut.disconnect();
        this.velOut.disconnect();
        this.modOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // Register Expansion Modules in Central Catalog
  // ---------------------------------------------------------------------------
  Object.assign(MODULE_CATALOG, {
    noise_sh: {
      type: 'noise_sh',
      shortName: 'NOISE / S&H',
      defaultTitle: 'NOISE & S&H',
      hp: 14,
      cls: NoiseShModule,
      description: 'White/Pink Noise + Clocked Sample & Hold mit Slew Limiter'
    },
    euclid: {
      type: 'euclid',
      shortName: 'EUCLID / DIV',
      defaultTitle: 'EUCLID & DIV',
      hp: 16,
      cls: EuclideanModule,
      description: 'Bjorklund Euklidischer Polyrhythmus-Trigger & Clock Divider'
    },
    turing: {
      type: 'turing',
      shortName: 'TURING / Q',
      defaultTitle: 'TURING & QUANT',
      hp: 16,
      cls: TuringQuantModule,
      description: 'Generatives Shift-Register mit Lock & Skalen-Quantizer'
    },
    drum: {
      type: 'drum',
      shortName: 'DRUM VOICE',
      defaultTitle: 'ANALOG DRUMS',
      hp: 16,
      cls: DrumVoiceModule,
      description: 'Analoge 808/909 Kick + Snare / Hi-Hat Percussion'
    },
    shimmer: {
      type: 'shimmer',
      shortName: 'CLOUD FX',
      defaultTitle: 'CLOUD SHIMMER',
      hp: 14,
      cls: GranularShimmerModule,
      description: 'Clouds-inspiriertes Shimmer-Diffuser-FX mit Freeze'
    },
    midi_cv: {
      type: 'midi_cv',
      shortName: 'MIDI / KEYS',
      defaultTitle: 'MIDI / KEY CV',
      hp: 15,
      cls: MidiCvModule,
      description: 'Web MIDI API & spielbares Keyboard (A–K) zu 1V/Oct CV/Gate'
    }
  });

  Eurorack.NoiseShModule = NoiseShModule;
  Eurorack.EuclideanModule = EuclideanModule;
  Eurorack.TuringQuantModule = TuringQuantModule;
  Eurorack.DrumVoiceModule = DrumVoiceModule;
  Eurorack.GranularShimmerModule = GranularShimmerModule;
  Eurorack.MidiCvModule = MidiCvModule;
})(window);
