'use strict';

/**
 * modules.js
 * Pure Web Audio DSP implementations for all 9 Eurorack module types.
 * Strictly separated from DOM rendering and SVG patch cable management.
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});
  const { DSP } = Eurorack;

  // ---------------------------------------------------------------------------
  // Base SynthModule Class
  // ---------------------------------------------------------------------------
  class SynthModule {
    constructor(engine, id, type, title) {
      this.engine = engine;
      this.id = id;
      this.type = type;
      this.title = title;
      this.ctx = engine.init();
      this.params = {};
      this.ports = [];
      this._paramListeners = new Set();
      this._destroyed = false;
    }

    getPortId(key) {
      return `${this.id}:${key}`;
    }

    registerPort({ key, label, direction, signalType, node = null, gateHandlers = null }) {
      const port = {
        id: this.getPortId(key),
        key,
        moduleId: this.id,
        label,
        direction,
        signalType,
        node,
        gateHandlers
      };
      this.ports.push(port);
      this.engine.registerPort(port);
      return port;
    }

    onParamChange(fn) {
      this._paramListeners.add(fn);
    }

    offParamChange(fn) {
      this._paramListeners.delete(fn);
    }

    _notifyParam(key, value) {
      for (const fn of this._paramListeners) {
        fn(key, value);
      }
    }

    setParam(key, value) {
      this.params[key] = value;
      this._applyParam(key, value);
      this._notifyParam(key, value);
    }

    getParam(key) {
      return this.params[key];
    }

    _applyParam(_key, _value) {
      // Override in subclasses
    }

    /** Smooth AudioParam update to prevent zipper noise during knob drags. */
    _smoothSet(audioParam, value, timeConstant = 0.012) {
      if (!audioParam || !this.ctx) return;
      const now = this.ctx.currentTime;
      try {
        audioParam.setTargetAtTime(value, now, timeConstant);
      } catch (_e) {
        audioParam.value = value;
      }
    }

    serialize() {
      return {
        id: this.id,
        type: this.type,
        title: this.title,
        params: { ...this.params }
      };
    }

    deserialize(paramObj) {
      if (!paramObj || typeof paramObj !== 'object') return;
      for (const [k, v] of Object.entries(paramObj)) {
        if (k in this.params) {
          this.setParam(k, v);
        }
      }
    }

    getVisualState() {
      return {};
    }

    destroy() {
      this._destroyed = true;
      for (const port of this.ports) {
        this.engine.unregisterPort(port.id);
      }
      this.ports = [];
      this._paramListeners.clear();
    }
  }

  // ---------------------------------------------------------------------------
  // 1. CLOCK & 8-STEP SEQUENCER (Lookahead Scheduler)
  // ---------------------------------------------------------------------------
  class SequencerModule extends SynthModule {
    constructor(engine, id, title = 'SEQ-8 CLOCK') {
      super(engine, id, 'sequencer', title);

      this.params = {
        bpm: 126,
        gateLength: 0.55,
        division: '1/16',
        playing: false,
        step0: 36, step1: 36, step2: 48, step3: 39,
        step4: 36, step5: 43, step6: 46, step7: 43,
        active0: true, active1: true, active2: true, active3: true,
        active4: true, active5: true, active6: true, active7: true
      };

      // Pitch CV output via ConstantSourceNode (1V/Oct, C3 = 0V)
      this.pitchSource = this.ctx.createConstantSource();
      this.pitchSource.offset.value = DSP.midiToVolts(this.params.step0);
      this.pitchOut = this.ctx.createGain();
      this.pitchOut.gain.value = 1.0;
      this.pitchSource.connect(this.pitchOut);
      this.pitchSource.start();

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

      // Precise Web Audio lookahead scheduler state
      this._timerId = null;
      this._lookaheadMs = 25;
      this._scheduleAheadSec = 0.12;
      this._nextStepTime = 0;
      this._scheduleIndex = 0;

      // Visual timeline queue for sample-accurate LED sync
      this._visualQueue = [];
      this._displayStep = 0;
      this._displayGateUntil = 0;

      // Stop scheduler cleanly when synth powers off
      this._onPowerChange = (powered) => {
        if (!powered && this.params.playing) {
          this.stop();
        }
      };
      this.engine.on('powerChange', this._onPowerChange);
    }

    _getStepDurationSec() {
      const beatSec = 60.0 / DSP.clamp(this.params.bpm, 40, 240);
      if (this.params.division === '1/4') return beatSec;
      if (this.params.division === '1/8') return beatSec * 0.5;
      return beatSec * 0.25; // default 1/16
    }

    _applyParam(key, value) {
      if (key === 'playing') {
        if (value) this._startScheduler();
        else this._stopScheduler();
      } else if (key.startsWith('step') && !this.params.playing) {
        const idx = parseInt(key.slice(4), 10);
        if (idx === this._displayStep) {
          this.pitchSource.offset.setValueAtTime(
            DSP.midiToVolts(value),
            this.ctx.currentTime
          );
        }
      }
    }

    start() {
      if (!this.params.playing) {
        this.setParam('playing', true);
      }
    }

    stop() {
      if (this.params.playing) {
        this.setParam('playing', false);
      } else {
        this._stopScheduler();
      }
    }

    togglePlay() {
      this.setParam('playing', !this.params.playing);
    }

    _startScheduler() {
      if (this._timerId !== null) return;
      this._scheduleIndex = 0;
      this._visualQueue = [];
      this._nextStepTime = this.ctx.currentTime + 0.03;

      this._schedulerTick();
      this._timerId = setInterval(() => this._schedulerTick(), this._lookaheadMs);
    }

    _stopScheduler() {
      if (this._timerId !== null) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
      this._visualQueue = [];
      this._displayGateUntil = 0;
      const gatePortId = this.getPortId('gate_out');
      this.engine.gateBus.emitGateOff(gatePortId, this.ctx.currentTime);
    }

    _schedulerTick() {
      if (!this.params.playing || !this.ctx || this._destroyed) return;
      if (this.ctx.state !== 'running') {
        this._nextStepTime = this.ctx.currentTime + 0.04;
        return;
      }

      const horizon = this.ctx.currentTime + this._scheduleAheadSec;
      // Guard against tab-backgrounding jump
      if (this._nextStepTime < this.ctx.currentTime - 0.2) {
        this._nextStepTime = this.ctx.currentTime + 0.02;
      }

      while (this._nextStepTime < horizon) {
        this._scheduleStep(this._scheduleIndex, this._nextStepTime);
        this._nextStepTime += this._getStepDurationSec();
        this._scheduleIndex = (this._scheduleIndex + 1) % 8;
      }
    }

    _scheduleStep(stepIdx, time) {
      const midi = this.params[`step${stepIdx}`];
      const active = Boolean(this.params[`active${stepIdx}`]);
      const stepDur = this._getStepDurationSec();
      const gateDur = Math.max(0.012, stepDur * DSP.clamp(this.params.gateLength, 0.1, 0.95));

      // Schedule Pitch CV slightly ahead by 0.5ms to settle before gate triggers envelopes
      const volts = DSP.midiToVolts(midi);
      this.pitchSource.offset.setValueAtTime(volts, Math.max(0, time - 0.0005));

      if (active) {
        const gatePortId = this.getPortId('gate_out');
        this.engine.gateBus.triggerGate(gatePortId, time, gateDur);
      }

      this._visualQueue.push({
        step: stepIdx,
        time,
        gateEnd: active ? time + gateDur : time
      });
    }

    getVisualState() {
      const now = this.ctx ? this.ctx.currentTime : 0;
      while (this._visualQueue.length > 0 && this._visualQueue[0].time <= now) {
        const ev = this._visualQueue.shift();
        this._displayStep = ev.step;
        this._displayGateUntil = ev.gateEnd;
      }
      return {
        playing: this.params.playing,
        currentStep: this._displayStep,
        gateHigh: this.params.playing && now < this._displayGateUntil
      };
    }

    /** Generate an instant musical C-minor / Phrygian 16-step 303 pattern. */
    randomizePattern() {
      const pool = [36, 36, 36, 39, 41, 43, 46, 48, 48, 51, 55];
      for (let i = 0; i < 16; i++) {
        const note = pool[Math.floor(Math.random() * pool.length)];
        const isRest = i > 0 && Math.random() < 0.16;
        const isTie = !isRest && i > 0 && Math.random() < 0.22;
        const isGlide = !isRest && Math.random() < 0.24;
        const isAccent = !isRest && Math.random() < 0.28;
        this.setParam(`step${i}`, note);
        this.setParam(`rest${i}`, isRest);
        this.setParam(`tie${i}`, isTie);
        this.setParam(`glide${i}`, isGlide);
        this.setParam(`accent${i}`, isAccent);
      }
    }

    /** Subtly mutate 2–3 random steps for live modular jamming. */
    mutatePattern() {
      const len = this._getPatternLength();
      const count = 2 + Math.floor(Math.random() * 2);
      for (let m = 0; m < count; m++) {
        const idx = Math.floor(Math.random() * len);
        const roll = Math.random();
        if (roll < 0.55) {
          const cur = this.params[`step${idx}`];
          const delta = [-12, -5, -2, 2, 3, 5, 7, 12][Math.floor(Math.random() * 8)];
          const next = DSP.quantizeMidi(DSP.clamp(cur + delta, 28, 64), 'minor', 0);
          this.setParam(`step${idx}`, next);
        } else if (roll < 0.72) {
          this.setParam(`glide${idx}`, !this.params[`glide${idx}`]);
        } else if (roll < 0.88) {
          this.setParam(`accent${idx}`, !this.params[`accent${idx}`]);
        } else {
          this.setParam(`rest${idx}`, !this.params[`rest${idx}`]);
        }
      }
    }

    /** Rotate all active steps left (-1) or right (+1). */
    shiftPattern(dir = 1) {
      const len = this._getPatternLength();
      const snap = [];
      for (let i = 0; i < len; i++) {
        snap.push({
          step: this.params[`step${i}`],
          rest: this.params[`rest${i}`],
          tie: this.params[`tie${i}`],
          glide: this.params[`glide${i}`],
          accent: this.params[`accent${i}`]
        });
      }
      for (let i = 0; i < len; i++) {
        const src = snap[(i - dir + len) % len];
        this.setParam(`step${i}`, src.step);
        this.setParam(`rest${i}`, src.rest);
        this.setParam(`tie${i}`, src.tie);
        this.setParam(`glide${i}`, src.glide);
        this.setParam(`accent${i}`, src.accent);
      }
    }

    destroy() {
      this._stopScheduler();
      this.engine.off('powerChange', this._onPowerChange);
      try {
        this.pitchSource.stop();
        this.pitchSource.disconnect();
        this.pitchOut.disconnect();
        this.accentSource.stop();
        this.accentSource.disconnect();
        this.accentOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 2. VCO (Full-Featured Oscillator with 1V/Oct Pitch CV, Linear FM & True PWM)
  // ---------------------------------------------------------------------------
  class VcoModule extends SynthModule {
    constructor(engine, id, title = 'VCO') {
      super(engine, id, 'vco', title);

      this.params = {
        waveform: 'sawtooth',
        coarse: 0,      // semitones (-24..+24 around C3 = 130.81Hz)
        fine: 0,        // cents (-100..+100)
        fmAmount: 0.0,  // 0..1 FM/PWM attenuator
        modMode: 'fm'   // 'fm' | 'pwm'
      };

      this.baseFreqC3 = DSP.midiToFreq(48); // 130.8128 Hz

      // Primary oscillator (Saw / Square / Triangle / Sine)
      this.osc = this.ctx.createOscillator();
      this.osc.type = this.params.waveform;
      this.osc.frequency.value = this.baseFreqC3;

      // Dedicated synced triangle oscillator for authentic analog-style PWM
      this.pwmTriOsc = this.ctx.createOscillator();
      this.pwmTriOsc.type = 'triangle';
      this.pwmTriOsc.frequency.value = this.baseFreqC3;

      this.pwmShaper = this.ctx.createWaveShaper();
      this.pwmShaper.curve = DSP.createPwmComparatorCurve(4096);
      this.pwmShaper.oversample = '4x';

      // Output branch crossfade gains
      this.stdBranchGain = this.ctx.createGain();
      this.pwmBranchGain = this.ctx.createGain();
      this.outputGain = this.ctx.createGain();
      this.outputGain.gain.value = 1.0;

      // Pitch CV input (1V/Oct => 1.0V * 1200 cents)
      this.pitchCvIn = this.ctx.createGain();
      this.pitchCvIn.gain.value = 1200;

      // PWM/FM CV input + Attenuator split
      this.modCvIn = this.ctx.createGain();
      this.modCvIn.gain.value = 1.0;

      this.fmDepthGain = this.ctx.createGain();
      this.fmDepthGain.gain.value = 0.0;

      this.pwmDepthGain = this.ctx.createGain();
      this.pwmDepthGain.gain.value = 0.0;

      // Internal wiring
      this.osc.connect(this.stdBranchGain);
      this.stdBranchGain.connect(this.outputGain);

      this.pwmTriOsc.connect(this.pwmShaper);
      this.pwmShaper.connect(this.pwmBranchGain);
      this.pwmBranchGain.connect(this.outputGain);

      // Pitch CV drives both oscillators in lockstep
      this.pitchCvIn.connect(this.osc.detune);
      this.pitchCvIn.connect(this.pwmTriOsc.detune);

      // Mod CV routes to linear FM and/or PWM comparator bias
      this.modCvIn.connect(this.fmDepthGain);
      this.fmDepthGain.connect(this.osc.frequency);
      this.fmDepthGain.connect(this.pwmTriOsc.frequency);

      this.modCvIn.connect(this.pwmDepthGain);
      this.pwmDepthGain.connect(this.pwmShaper);

      this._syncOscParams();
      this.osc.start();
      this.pwmTriOsc.start();

      this.registerPort({
        key: 'pitch_in',
        label: 'PITCH CV',
        direction: 'in',
        signalType: 'audio',
        node: this.pitchCvIn
      });
      this.registerPort({
        key: 'fm_in',
        label: 'PWM/FM IN',
        direction: 'in',
        signalType: 'audio',
        node: this.modCvIn
      });
      this.registerPort({
        key: 'audio_out',
        label: 'AUDIO OUT',
        direction: 'out',
        signalType: 'audio',
        node: this.outputGain
      });
    }

    _syncOscParams() {
      const freq = this.baseFreqC3 * Math.pow(2, this.params.coarse / 12);
      this._smoothSet(this.osc.frequency, freq, 0.008);
      this._smoothSet(this.pwmTriOsc.frequency, freq, 0.008);

      this._smoothSet(this.osc.detune, this.params.fine, 0.008);
      this._smoothSet(this.pwmTriOsc.detune, this.params.fine, 0.008);

      const validWaves = ['sawtooth', 'square', 'triangle', 'sine'];
      if (validWaves.includes(this.params.waveform)) {
        this.osc.type = this.params.waveform;
      }

      const usePwmEngine = this.params.modMode === 'pwm' && this.params.waveform === 'square';
      // Keep clean headroom (~0.52) so multi-oscillator patches stay warm and punchy
      const level = this.params.waveform === 'sine' || this.params.waveform === 'triangle' ? 0.62 : 0.48;
      this._smoothSet(this.stdBranchGain.gain, usePwmEngine ? 0.0 : level, 0.01);
      this._smoothSet(this.pwmBranchGain.gain, usePwmEngine ? 0.46 : 0.0, 0.01);

      // Exponential taper on FM knob for fine control at subtle vibrato & massive range at max
      const amt = DSP.clamp(this.params.fmAmount, 0, 1);
      if (usePwmEngine) {
        this._smoothSet(this.fmDepthGain.gain, 0.0, 0.01);
        this._smoothSet(this.pwmDepthGain.gain, amt * 0.84, 0.01);
      } else {
        // Linear audio-rate FM up to ±1400 Hz
        const fmHz = Math.pow(amt, 1.7) * 1400;
        this._smoothSet(this.fmDepthGain.gain, fmHz, 0.01);
        this._smoothSet(this.pwmDepthGain.gain, 0.0, 0.01);
      }
    }

    _applyParam(key, value) {
      if (key === 'modMode' && value === 'pwm' && this.params.waveform !== 'square') {
        // Automatically select Square when user switches to PWM mode for instant audible PWM
        this.params.waveform = 'square';
        this._notifyParam('waveform', 'square');
      }
      this._syncOscParams();
    }

    destroy() {
      try {
        this.osc.stop();
        this.pwmTriOsc.stop();
        this.osc.disconnect();
        this.pwmTriOsc.disconnect();
        this.pwmShaper.disconnect();
        this.stdBranchGain.disconnect();
        this.pwmBranchGain.disconnect();
        this.outputGain.disconnect();
        this.pitchCvIn.disconnect();
        this.modCvIn.disconnect();
        this.fmDepthGain.disconnect();
        this.pwmDepthGain.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 3. 4-CHANNEL MIXER & RING MODULATOR (DC-Coupled Audio/CV Mixer + In1 x In2)
  // ---------------------------------------------------------------------------
  class MixerRingModModule extends SynthModule {
    constructor(engine, id, title = 'MIX-4 / RING') {
      super(engine, id, 'mixer', title);

      this.params = {
        ch1: 0.75,
        ch2: 0.65,
        ch3: 0.5,
        ch4: 0.5
      };

      this.chGains = [
        this.ctx.createGain(),
        this.ctx.createGain(),
        this.ctx.createGain(),
        this.ctx.createGain()
      ];

      this.mixOut = this.ctx.createGain();
      this.mixOut.gain.value = 1.0;

      // 4-quadrant analog-style Ring Modulator: Out = (In1 * ch1) * (In2 * ch2)
      this.ringMultiplier = this.ctx.createGain();
      this.ringMultiplier.gain.value = 0.0; // modulated directly by CH2!
      this.ringOut = this.ctx.createGain();
      this.ringOut.gain.value = 1.55; // makeup gain for two ~0.5V signals multiplied

      this.chGains.forEach((g, idx) => {
        g.gain.value = this.params[`ch${idx + 1}`];
        g.connect(this.mixOut);
      });

      this.chGains[0].connect(this.ringMultiplier);
      this.chGains[1].connect(this.ringMultiplier.gain);
      this.ringMultiplier.connect(this.ringOut);

      this.registerPort({ key: 'in1', label: 'IN 1 (X)', direction: 'in', signalType: 'audio', node: this.chGains[0] });
      this.registerPort({ key: 'in2', label: 'IN 2 (Y)', direction: 'in', signalType: 'audio', node: this.chGains[1] });
      this.registerPort({ key: 'in3', label: 'IN 3', direction: 'in', signalType: 'audio', node: this.chGains[2] });
      this.registerPort({ key: 'in4', label: 'IN 4', direction: 'in', signalType: 'audio', node: this.chGains[3] });
      this.registerPort({ key: 'mix_out', label: 'MIX OUT', direction: 'out', signalType: 'audio', node: this.mixOut });
      this.registerPort({ key: 'ring_out', label: 'RING OUT', direction: 'out', signalType: 'audio', node: this.ringOut });
    }

    _applyParam(key, value) {
      const m = /^ch([1-4])$/.exec(key);
      if (m) {
        const idx = parseInt(m[1], 10) - 1;
        this._smoothSet(this.chGains[idx].gain, DSP.clamp(value, 0, 1.2), 0.01);
      }
    }

    destroy() {
      try {
        this.chGains.forEach((g) => g.disconnect());
        this.mixOut.disconnect();
        this.ringMultiplier.disconnect();
        this.ringOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 4. ADSR ENVELOPE GENERATOR (ConstantSourceNode + Gate Bus + Manual Trigger)
  // ---------------------------------------------------------------------------
  class AdsrModule extends SynthModule {
    constructor(engine, id, title = 'ADSR') {
      super(engine, id, 'adsr', title);

      this.params = {
        attack: 0.012,
        decay: 0.22,
        sustain: 0.45,
        release: 0.28
      };

      this.envSource = this.ctx.createConstantSource();
      this.envSource.offset.value = 0.0;
      this.envOut = this.ctx.createGain();
      this.envOut.gain.value = 1.0;

      // Lightweight analyser for accurate real-time Status LED brightness
      this.envAnalyser = this.ctx.createAnalyser();
      this.envAnalyser.fftSize = 64;
      this._envBuf = new Float32Array(64);

      this.envSource.connect(this.envOut);
      this.envOut.connect(this.envAnalyser);
      this.envSource.start();

      this._manualHeld = false;
      this._lastGateOnTime = -1;
      this._lastGateOffTime = -1;

      this.registerPort({
        key: 'gate_in',
        label: 'GATE IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.triggerGateOn(time),
          onGateOff: (time) => this.triggerGateOff(time)
        }
      });
      this.registerPort({
        key: 'env_out',
        label: 'ENV CV',
        direction: 'out',
        signalType: 'audio',
        node: this.envOut
      });
    }

    triggerGateOn(time) {
      if (this._destroyed || !this.ctx) return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const attack = Math.max(0.002, this.params.attack);
      const decay = Math.max(0.005, this.params.decay);
      const sustain = DSP.clamp(this.params.sustain, 0.0, 1.0);

      const param = this.envSource.offset;
      DSP.anchorParam(param, t);
      param.linearRampToValueAtTime(1.0, t + attack);
      param.setTargetAtTime(sustain, t + attack, decay / 3.8);

      this._lastGateOnTime = t;
    }

    triggerGateOff(time) {
      if (this._destroyed || !this.ctx) return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const release = Math.max(0.005, this.params.release);

      const param = this.envSource.offset;
      DSP.anchorParam(param, t);
      param.setTargetAtTime(0.0, t, release / 4.2);

      this._lastGateOffTime = t;
    }

    manualGateOn() {
      if (this._manualHeld) return;
      this._manualHeld = true;
      this.triggerGateOn(this.ctx.currentTime);
    }

    manualGateOff() {
      if (!this._manualHeld) return;
      this._manualHeld = false;
      this.triggerGateOff(this.ctx.currentTime);
    }

    getVisualState() {
      if (!this.envAnalyser || !this._envBuf) return { level: 0, gateActive: false };
      this.envAnalyser.getFloatTimeDomainData(this._envBuf);
      const level = DSP.clamp(this._envBuf[0], 0, 1);
      const now = this.ctx ? this.ctx.currentTime : 0;
      const gateActive = this._manualHeld || (this._lastGateOnTime > this._lastGateOffTime && now >= this._lastGateOnTime);
      return { level, gateActive };
    }

    destroy() {
      try {
        this.envSource.stop();
        this.envSource.disconnect();
        this.envOut.disconnect();
        this.envAnalyser.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 5. DUAL LFO (Two Independent Bipolar Modulators with Live LEDs)
  // ---------------------------------------------------------------------------
  class DualLfoModule extends SynthModule {
    constructor(engine, id, title = 'DUAL LFO') {
      super(engine, id, 'lfo', title);

      this.params = {
        rateA: 1.2,
        depthA: 0.55,
        waveA: 'sine',
        rateB: 0.28,
        depthB: 0.45,
        waveB: 'triangle'
      };

      this.oscA = this.ctx.createOscillator();
      this.oscA.type = this.params.waveA;
      this.oscA.frequency.value = this.params.rateA;
      this.depthA = this.ctx.createGain();
      this.depthA.gain.value = this.params.depthA;
      this.analyserA = this.ctx.createAnalyser();
      this.analyserA.fftSize = 64;
      this._bufA = new Float32Array(64);

      this.oscA.connect(this.depthA);
      this.depthA.connect(this.analyserA);
      this.oscA.start();

      this.oscB = this.ctx.createOscillator();
      this.oscB.type = this.params.waveB;
      this.oscB.frequency.value = this.params.rateB;
      this.depthB = this.ctx.createGain();
      this.depthB.gain.value = this.params.depthB;
      this.analyserB = this.ctx.createAnalyser();
      this.analyserB.fftSize = 64;
      this._bufB = new Float32Array(64);

      this.oscB.connect(this.depthB);
      this.depthB.connect(this.analyserB);
      this.oscB.start();

      this.registerPort({ key: 'out_a', label: 'LFO 1 CV', direction: 'out', signalType: 'audio', node: this.depthA });
      this.registerPort({ key: 'out_b', label: 'LFO 2 CV', direction: 'out', signalType: 'audio', node: this.depthB });
    }

    _applyParam(key, value) {
      const validWaves = ['sine', 'triangle', 'sawtooth', 'square'];
      if (key === 'rateA') this._smoothSet(this.oscA.frequency, DSP.clamp(value, 0.05, 30), 0.015);
      else if (key === 'depthA') this._smoothSet(this.depthA.gain, DSP.clamp(value, 0, 1), 0.012);
      else if (key === 'waveA' && validWaves.includes(value)) this.oscA.type = value;
      else if (key === 'rateB') this._smoothSet(this.oscB.frequency, DSP.clamp(value, 0.05, 30), 0.015);
      else if (key === 'depthB') this._smoothSet(this.depthB.gain, DSP.clamp(value, 0, 1), 0.012);
      else if (key === 'waveB' && validWaves.includes(value)) this.oscB.type = value;
    }

    getVisualState() {
      this.analyserA.getFloatTimeDomainData(this._bufA);
      this.analyserB.getFloatTimeDomainData(this._bufB);
      return {
        valA: DSP.clamp(this._bufA[0], -1, 1),
        valB: DSP.clamp(this._bufB[0], -1, 1)
      };
    }

    destroy() {
      try {
        this.oscA.stop();
        this.oscB.stop();
        this.oscA.disconnect();
        this.oscB.disconnect();
        this.depthA.disconnect();
        this.depthB.disconnect();
        this.analyserA.disconnect();
        this.analyserB.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 6. MULTIMODE VCF (LP / HP / BP + Exponential Bipolar Cutoff Attenuverter)
  // ---------------------------------------------------------------------------
  class VcfModule extends SynthModule {
    constructor(engine, id, title = 'MULTIMODE VCF') {
      super(engine, id, 'vcf', title);

      this.params = {
        mode: 'lowpass',
        cutoff: 850,
        resonance: 4.5,
        cvAmount: 0.55 // Bipolar -1.0 .. +1.0 (maps to ±6000 cents = ±5 octaves!)
      };

      this.audioIn = this.ctx.createGain();
      this.audioIn.gain.value = 1.0;

      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = this.params.mode;
      this.filter.frequency.value = this.params.cutoff;
      this.filter.Q.value = this.params.resonance;

      this.audioOut = this.ctx.createGain();
      this.audioOut.gain.value = 1.0;

      // Bipolar attenuverter driving filter.detune for musical exponential sweeps
      this.cutoffCvIn = this.ctx.createGain();
      this.cutoffCvIn.gain.value = this.params.cvAmount * 6000;

      this.audioIn.connect(this.filter);
      this.filter.connect(this.audioOut);
      this.cutoffCvIn.connect(this.filter.detune);

      this.registerPort({ key: 'audio_in', label: 'AUDIO IN', direction: 'in', signalType: 'audio', node: this.audioIn });
      this.registerPort({ key: 'cutoff_cv', label: 'CUTOFF CV', direction: 'in', signalType: 'audio', node: this.cutoffCvIn });
      this.registerPort({ key: 'audio_out', label: 'AUDIO OUT', direction: 'out', signalType: 'audio', node: this.audioOut });
    }

    _applyParam(key, value) {
      const validModes = ['lowpass', 'highpass', 'bandpass'];
      if (key === 'mode' && validModes.includes(value)) {
        this.filter.type = value;
      } else if (key === 'cutoff') {
        this._smoothSet(this.filter.frequency, DSP.clamp(value, 25, 18000), 0.01);
      } else if (key === 'resonance') {
        this._smoothSet(this.filter.Q, DSP.clamp(value, 0.5, 22), 0.01);
      } else if (key === 'cvAmount') {
        this._smoothSet(this.cutoffCvIn.gain, DSP.clamp(value, -1, 1) * 6000, 0.01);
      }
    }

    destroy() {
      try {
        this.audioIn.disconnect();
        this.filter.disconnect();
        this.audioOut.disconnect();
        this.cutoffCvIn.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 7. DUAL VCA (Two Linear Voltage-Controlled Amplifiers with Initial Gain Bias)
  // ---------------------------------------------------------------------------
  class DualVcaModule extends SynthModule {
    constructor(engine, id, title = 'DUAL VCA') {
      super(engine, id, 'vca', title);

      this.params = {
        gainA: 0.0,
        gainB: 0.0
      };

      // Channel 1
      this.inA = this.ctx.createGain();
      this.vcaA = this.ctx.createGain();
      this.vcaA.gain.value = this.params.gainA;
      this.outA = this.ctx.createGain();
      this.cvInA = this.ctx.createGain();
      this.cvInA.gain.value = 1.0;

      this.inA.connect(this.vcaA);
      this.vcaA.connect(this.outA);
      this.cvInA.connect(this.vcaA.gain);

      // Channel 2
      this.inB = this.ctx.createGain();
      this.vcaB = this.ctx.createGain();
      this.vcaB.gain.value = this.params.gainB;
      this.outB = this.ctx.createGain();
      this.cvInB = this.ctx.createGain();
      this.cvInB.gain.value = 1.0;

      this.inB.connect(this.vcaB);
      this.vcaB.connect(this.outB);
      this.cvInB.connect(this.vcaB.gain);

      this.registerPort({ key: 'in_a', label: 'IN 1', direction: 'in', signalType: 'audio', node: this.inA });
      this.registerPort({ key: 'cv_a', label: 'CV 1', direction: 'in', signalType: 'audio', node: this.cvInA });
      this.registerPort({ key: 'out_a', label: 'OUT 1', direction: 'out', signalType: 'audio', node: this.outA });

      this.registerPort({ key: 'in_b', label: 'IN 2', direction: 'in', signalType: 'audio', node: this.inB });
      this.registerPort({ key: 'cv_b', label: 'CV 2', direction: 'in', signalType: 'audio', node: this.cvInB });
      this.registerPort({ key: 'out_b', label: 'OUT 2', direction: 'out', signalType: 'audio', node: this.outB });
    }

    _applyParam(key, value) {
      if (key === 'gainA') this._smoothSet(this.vcaA.gain, DSP.clamp(value, 0, 1), 0.01);
      else if (key === 'gainB') this._smoothSet(this.vcaB.gain, DSP.clamp(value, 0, 1), 0.01);
    }

    destroy() {
      try {
        this.inA.disconnect();
        this.vcaA.disconnect();
        this.outA.disconnect();
        this.cvInA.disconnect();
        this.inB.disconnect();
        this.vcaB.disconnect();
        this.outB.disconnect();
        this.cvInB.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 8. STEREO DELAY & REVERB (Ping-Pong Stereo Tape Delay + Algorithmic Convolver)
  // ---------------------------------------------------------------------------
  class StereoFxModule extends SynthModule {
    constructor(engine, id, title = 'STEREO FX') {
      super(engine, id, 'fx', title);

      this.params = {
        delayTime: 0.31,
        feedback: 0.42,
        reverb: 0.38,
        dryWet: 0.36
      };

      this.audioIn = this.ctx.createGain();
      this.audioIn.gain.value = 1.0;

      // Dry path (preserves stereo if stereo fed, upmixes cleanly if mono)
      this.dryGain = this.ctx.createGain();

      // Stereo Ping-Pong Delay section
      this.delayL = this.ctx.createDelay(1.5);
      this.delayR = this.ctx.createDelay(1.5);
      this.delayL.delayTime.value = this.params.delayTime;
      this.delayR.delayTime.value = this.params.delayTime * 0.75;

      // Warm analog feedback damping filters
      this.dampL = this.ctx.createBiquadFilter();
      this.dampL.type = 'lowpass';
      this.dampL.frequency.value = 4200;

      this.dampR = this.ctx.createBiquadFilter();
      this.dampR.type = 'lowpass';
      this.dampR.frequency.value = 3700;

      this.fbLToR = this.ctx.createGain();
      this.fbRToL = this.ctx.createGain();
      this.fbLToR.gain.value = this.params.feedback;
      this.fbRToL.gain.value = this.params.feedback;

      this.delayMerger = this.ctx.createChannelMerger(2);
      this.delayLevel = this.ctx.createGain();
      this.delayLevel.gain.value = 0.78;

      // Convolver Reverb section
      this.revHp = this.ctx.createBiquadFilter();
      this.revHp.type = 'highpass';
      this.revHp.frequency.value = 130;

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this.engine.sharedReverbImpulse;

      this.reverbGain = this.ctx.createGain();
      this.reverbGain.gain.value = this.params.reverb;

      this.delayToRevSend = this.ctx.createGain();
      this.delayToRevSend.gain.value = 0.25;

      // Master Wet & Output Stereo Bus
      this.wetGain = this.ctx.createGain();
      this.audioOut = this.ctx.createGain();
      this.audioOut.channelCount = 2;
      this.audioOut.channelCountMode = 'explicit';

      // Wiring: Dry
      this.audioIn.connect(this.dryGain);
      this.dryGain.connect(this.audioOut);

      // Wiring: Stereo Ping-Pong Delay
      this.audioIn.connect(this.delayL);
      this.delayL.connect(this.dampL);
      this.dampL.connect(this.delayMerger, 0, 0); // Left channel
      this.dampL.connect(this.fbLToR);
      this.fbLToR.connect(this.delayR);

      this.delayR.connect(this.dampR);
      this.dampR.connect(this.delayMerger, 0, 1); // Right channel
      this.dampR.connect(this.fbRToL);
      this.fbRToL.connect(this.delayL);

      this.delayMerger.connect(this.delayLevel);
      this.delayLevel.connect(this.wetGain);

      // Wiring: Stereo Convolver Reverb (from dry input + subtle delay bloom)
      this.audioIn.connect(this.revHp);
      this.delayLevel.connect(this.delayToRevSend);
      this.delayToRevSend.connect(this.revHp);
      this.revHp.connect(this.convolver);
      this.convolver.connect(this.reverbGain);
      this.reverbGain.connect(this.wetGain);

      this.wetGain.connect(this.audioOut);

      this._syncMix();

      this.registerPort({ key: 'audio_in', label: 'AUDIO IN', direction: 'in', signalType: 'audio', node: this.audioIn });
      this.registerPort({ key: 'audio_out', label: 'STEREO OUT', direction: 'out', signalType: 'audio', node: this.audioOut });
    }

    _syncMix() {
      const dw = DSP.clamp(this.params.dryWet, 0, 1);
      // Equal-power dry/wet curve
      const dry = Math.cos(dw * Math.PI * 0.5);
      const wet = Math.sin(dw * Math.PI * 0.5) * 1.1;
      this._smoothSet(this.dryGain.gain, dry, 0.015);
      this._smoothSet(this.wetGain.gain, wet, 0.015);
      this._smoothSet(this.reverbGain.gain, DSP.clamp(this.params.reverb, 0, 1) * 1.25, 0.015);
    }

    _applyParam(key, value) {
      if (key === 'delayTime') {
        const dt = DSP.clamp(value, 0.02, 1.0);
        this._smoothSet(this.delayL.delayTime, dt, 0.035);
        this._smoothSet(this.delayR.delayTime, dt * 0.75, 0.035);
      } else if (key === 'feedback') {
        const fb = DSP.clamp(value, 0, 0.86);
        this._smoothSet(this.fbLToR.gain, fb, 0.015);
        this._smoothSet(this.fbRToL.gain, fb, 0.015);
      } else if (key === 'reverb' || key === 'dryWet') {
        this._syncMix();
      }
    }

    destroy() {
      try {
        this.audioIn.disconnect();
        this.dryGain.disconnect();
        this.delayL.disconnect();
        this.delayR.disconnect();
        this.dampL.disconnect();
        this.dampR.disconnect();
        this.fbLToR.disconnect();
        this.fbRToL.disconnect();
        this.delayMerger.disconnect();
        this.delayLevel.disconnect();
        this.revHp.disconnect();
        this.convolver.disconnect();
        this.reverbGain.disconnect();
        this.delayToRevSend.disconnect();
        this.wetGain.disconnect();
        this.audioOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 9. OSCILLOSCOPE & MASTER OUT
  // ---------------------------------------------------------------------------
  class MasterScopeModule extends SynthModule {
    constructor(engine, id, title = 'SCOPE / MASTER') {
      super(engine, id, 'master', title);

      this.params = {
        volume: 0.78,
        scopeMode: 'wave' // 'wave' | 'fft' | 'xy'
      };

      this.mainIn = this.ctx.createGain();
      this.mainIn.channelCount = 2;
      this.mainIn.channelCountMode = 'explicit';

      this.volumeGain = this.ctx.createGain();
      this.volumeGain.gain.value = this.params.volume * this.params.volume * 1.1;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.0;
      this._waveBuf = new Float32Array(this.analyser.fftSize);

      // FFT Spectrum analyser
      this.fftAnalyser = this.ctx.createAnalyser();
      this.fftAnalyser.fftSize = 512;
      this.fftAnalyser.smoothingTimeConstant = 0.78;
      this._fftBuf = new Uint8Array(this.fftAnalyser.frequencyBinCount);

      // Stereo ChannelSplitter for true Lissajous XY Phase Scope
      this.splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserR = this.ctx.createAnalyser();
      this.analyserL.fftSize = 512;
      this.analyserR.fftSize = 512;
      this._xyBufL = new Float32Array(512);
      this._xyBufR = new Float32Array(512);

      this.mainIn.connect(this.volumeGain);
      this.volumeGain.connect(this.analyser);
      this.volumeGain.connect(this.fftAnalyser);
      this.volumeGain.connect(this.splitter);
      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);
      this.analyser.connect(this.engine.masterBus);

      this.registerPort({
        key: 'main_in',
        label: 'MAIN IN',
        direction: 'in',
        signalType: 'audio',
        node: this.mainIn
      });
    }

    _applyParam(key, value) {
      if (key === 'volume') {
        // Gentle musical taper (0..1.2)
        const v = DSP.clamp(value, 0, 1.2);
        this._smoothSet(this.volumeGain.gain, v * v * 1.1, 0.012);
      }
    }

    getWaveformBuffer() {
      this.analyser.getFloatTimeDomainData(this._waveBuf);
      return this._waveBuf;
    }

    getSpectrumBuffer() {
      this.fftAnalyser.getByteFrequencyData(this._fftBuf);
      return this._fftBuf;
    }

    getStereoXyBuffers() {
      this.analyserL.getFloatTimeDomainData(this._xyBufL);
      this.analyserR.getFloatTimeDomainData(this._xyBufR);
      return { left: this._xyBufL, right: this._xyBufR };
    }

    getVisualState() {
      const meter = this.engine.getMasterMeter();
      return {
        peak: meter.peak,
        clipping: meter.clipping,
        scopeMode: this.params.scopeMode,
        recording: this.engine.isRecording,
        recDuration: this.engine.getRecordingDurationSec()
      };
    }

    destroy() {
      try {
        this.mainIn.disconnect();
        this.volumeGain.disconnect();
        this.analyser.disconnect();
        this.fftAnalyser.disconnect();
        this.splitter.disconnect();
        this.analyserL.disconnect();
        this.analyserR.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 1B. 16-STEP SEQUENCER WITH REST / TIE / GLIDE (TB-303 / Eurorack Style)
  // ---------------------------------------------------------------------------
  class Sequencer16Module extends SynthModule {
    constructor(engine, id, title = '16-STEP SEQ') {
      super(engine, id, 'seq16', title);

      const defaultNotes = [
        36, 36, 48, 39, 36, 36, 43, 46,
        36, 36, 41, 43, 51, 48, 46, 43
      ];

      this.params = {
        bpm: 134,
        gateLength: 0.52,
        glideTime: 0.085,
        length: 16,
        division: '1/16',
        playing: false
      };

      for (let i = 0; i < 16; i++) {
        this.params[`step${i}`] = defaultNotes[i];
        this.params[`rest${i}`] = false;
        this.params[`tie${i}`] = false;
        this.params[`glide${i}`] = false;
        this.params[`accent${i}`] = false;
      }

      // 1V/Oct Pitch CV output (ConstantSourceNode with smooth RC portamento glide)
      this.pitchSource = this.ctx.createConstantSource();
      this.pitchSource.offset.value = DSP.midiToVolts(this.params.step0);
      this.pitchOut = this.ctx.createGain();
      this.pitchOut.gain.value = 1.0;
      this.pitchSource.connect(this.pitchOut);
      this.pitchSource.start();

      // TB-303 Accent CV Envelope output (snappy 0..+1V burst on accented steps)
      this.accentSource = this.ctx.createConstantSource();
      this.accentSource.offset.value = 0.0;
      this.accentOut = this.ctx.createGain();
      this.accentOut.gain.value = 1.0;
      this.accentSource.connect(this.accentOut);
      this.accentSource.start();

      this.registerPort({
        key: 'pitch_out',
        label: 'PITCH CV',
        direction: 'out',
        signalType: 'audio',
        node: this.pitchOut
      });
      this.registerPort({
        key: 'accent_out',
        label: 'ACCENT CV',
        direction: 'out',
        signalType: 'audio',
        node: this.accentOut
      });
      this.registerPort({
        key: 'gate_out',
        label: 'GATE OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'clk_out',
        label: 'CLK OUT',
        direction: 'out',
        signalType: 'gate',
        node: null
      });
      this.registerPort({
        key: 'reset_in',
        label: 'RESET IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: () => {
            this._scheduleIndex = 0;
          },
          onGateOff: () => {}
        }
      });

      // Precise Web Audio Lookahead Scheduler State
      this._timerId = null;
      this._lookaheadMs = 25;
      this._scheduleAheadSec = 0.12;
      this._nextStepTime = 0;
      this._scheduleIndex = 0;

      // Legato TIE & Portamento GLIDE State Machine
      this._gateIsOpen = false;
      this._hasPlayedNote = false;
      this._lastPitchVolts = DSP.midiToVolts(this.params.step0);

      // Visual timeline queue for sample-accurate LED sync
      this._visualQueue = [];
      this._displayStep = 0;
      this._displayGateUntil = 0;
      this._displayGliding = false;

      this._onPowerChange = (powered) => {
        if (!powered && this.params.playing) {
          this.stop();
        }
      };
      this.engine.on('powerChange', this._onPowerChange);
    }

    _getStepDurationSec() {
      const beatSec = 60.0 / DSP.clamp(this.params.bpm, 40, 240);
      if (this.params.division === '1/4') return beatSec;
      if (this.params.division === '1/8') return beatSec * 0.5;
      return beatSec * 0.25; // 1/16
    }

    _getPatternLength() {
      return DSP.clamp(Math.round(this.params.length || 16), 1, 16);
    }

    _applyParam(key, value) {
      if (key === 'playing') {
        if (value) this._startScheduler();
        else this._stopScheduler();
        return;
      }

      // REST and TIE are mutually exclusive on the same step
      if (key.startsWith('rest') && value === true) {
        const idx = key.slice(4);
        if (this.params[`tie${idx}`]) {
          this.params[`tie${idx}`] = false;
          this._notifyParam(`tie${idx}`, false);
        }
        return;
      }
      if (key.startsWith('tie') && value === true) {
        const idx = key.slice(3);
        if (this.params[`rest${idx}`]) {
          this.params[`rest${idx}`] = false;
          this._notifyParam(`rest${idx}`, false);
        }
        return;
      }

      // Live pitch preview when stopped and adjusting current step
      if (key.startsWith('step') && !this.params.playing) {
        const idx = parseInt(key.slice(4), 10);
        if (idx === this._displayStep) {
          const volts = DSP.midiToVolts(value);
          this.pitchSource.offset.setValueAtTime(volts, this.ctx.currentTime);
          this._lastPitchVolts = volts;
        }
      }
    }

    start() {
      if (!this.params.playing) {
        this.setParam('playing', true);
      }
    }

    stop() {
      if (this.params.playing) {
        this.setParam('playing', false);
      } else {
        this._stopScheduler();
      }
    }

    togglePlay() {
      this.setParam('playing', !this.params.playing);
    }

    _startScheduler() {
      if (this._timerId !== null) return;
      this._scheduleIndex = 0;
      this._gateIsOpen = false;
      this._hasPlayedNote = false;
      this._visualQueue = [];
      this._nextStepTime = this.ctx.currentTime + 0.03;

      this._schedulerTick();
      this._timerId = setInterval(() => this._schedulerTick(), this._lookaheadMs);
    }

    _stopScheduler() {
      if (this._timerId !== null) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
      this._visualQueue = [];
      this._displayGateUntil = 0;
      this._displayGliding = false;
      this._gateIsOpen = false;
      this._hasPlayedNote = false;
      const now = this.ctx.currentTime;
      this.engine.gateBus.emitGateOff(this.getPortId('gate_out'), now);
      this.engine.gateBus.emitGateOff(this.getPortId('clk_out'), now);
    }

    _schedulerTick() {
      if (!this.params.playing || !this.ctx || this._destroyed) return;
      if (this.ctx.state !== 'running') {
        this._nextStepTime = this.ctx.currentTime + 0.04;
        return;
      }

      const horizon = this.ctx.currentTime + this._scheduleAheadSec;
      if (this._nextStepTime < this.ctx.currentTime - 0.2) {
        this._nextStepTime = this.ctx.currentTime + 0.02;
        this._gateIsOpen = false;
      }

      while (this._nextStepTime < horizon) {
        const len = this._getPatternLength();
        if (this._scheduleIndex >= len) {
          this._scheduleIndex = 0;
        }
        this._scheduleStep(this._scheduleIndex, this._nextStepTime, len);
        this._nextStepTime += this._getStepDurationSec();
        this._scheduleIndex = (this._scheduleIndex + 1) % len;
      }
    }

    _scheduleStep(stepIdx, time, patternLen) {
      const nextIdx = (stepIdx + 1) % patternLen;
      const stepDur = this._getStepDurationSec();
      const gateDur = Math.max(0.012, stepDur * DSP.clamp(this.params.gateLength, 0.1, 0.95));
      const glideSec = DSP.clamp(this.params.glideTime, 0.015, 0.45);

      const currRest = Boolean(this.params[`rest${stepIdx}`]);
      const currTie = !currRest && Boolean(this.params[`tie${stepIdx}`]);
      const currGlide = !currRest && Boolean(this.params[`glide${stepIdx}`]);
      const currAccent = !currRest && Boolean(this.params[`accent${stepIdx}`]);

      const nextRest = Boolean(this.params[`rest${nextIdx}`]);
      const nextTie = !nextRest && Boolean(this.params[`tie${nextIdx}`]);

      const gatePortId = this.getPortId('gate_out');
      const clkPortId = this.getPortId('clk_out');
      const pitchParam = this.pitchSource.offset;

      // Always emit steady clock pulse on CLK OUT
      this.engine.gateBus.triggerGate(clkPortId, time, Math.min(0.018, stepDur * 0.35));

      // Case 1: REST — no gate, preserve previous pitch for clean release tails
      if (currRest) {
        if (this._gateIsOpen) {
          this.engine.gateBus.emitGateOff(gatePortId, time);
          this._gateIsOpen = false;
        }
        this._visualQueue.push({ step: stepIdx, time, gateEnd: time, gliding: false });
        return;
      }

      // Schedule TB-303 Accent CV spike on accented steps
      if (currAccent) {
        const accParam = this.accentSource.offset;
        DSP.anchorParam(accParam, time);
        accParam.linearRampToValueAtTime(1.0, time + 0.004);
        accParam.setTargetAtTime(0.0, time + 0.004, Math.max(0.03, stepDur * 0.45));
      }

      const targetVolts = DSP.midiToVolts(this.params[`step${stepIdx}`]);
      const doGlide = currGlide && this._hasPlayedNote && Math.abs(targetVolts - this._lastPitchVolts) > 0.0001;

      // Case 2: TIE continuing an already-open gate (legato sustain, no envelope retrigger!)
      if (currTie && this._gateIsOpen) {
        if (doGlide) {
          DSP.anchorParam(pitchParam, time);
          pitchParam.setTargetAtTime(targetVolts, time, glideSec / 3.4);
        } else {
          DSP.anchorParam(pitchParam, time);
          pitchParam.setValueAtTime(targetVolts, time);
        }
        this._lastPitchVolts = targetVolts;

        if (!nextTie) {
          this.engine.gateBus.emitGateOff(gatePortId, time + gateDur);
          this._gateIsOpen = false;
        }
        this._visualQueue.push({
          step: stepIdx,
          time,
          gateEnd: nextTie ? time + stepDur : time + gateDur,
          gliding: doGlide
        });
        return;
      }

      // Case 3: Normal Note (or TIE fallback when entering after a REST / start)
      if (doGlide) {
        DSP.anchorParam(pitchParam, time);
        pitchParam.setTargetAtTime(targetVolts, time, glideSec / 3.4);
      } else {
        const settleTime = Math.max(0, time - 0.0005);
        DSP.anchorParam(pitchParam, settleTime);
        pitchParam.setValueAtTime(targetVolts, settleTime);
      }
      this._lastPitchVolts = targetVolts;
      this._hasPlayedNote = true;

      // Guard against re-triggering if gate was left open during live user toggle
      if (this._gateIsOpen) {
        this.engine.gateBus.emitGateOff(gatePortId, Math.max(0, time - 0.002));
      }

      this.engine.gateBus.emitGateOn(gatePortId, time);
      if (nextTie) {
        this._gateIsOpen = true;
      } else {
        this.engine.gateBus.emitGateOff(gatePortId, time + gateDur);
        this._gateIsOpen = false;
      }

      this._visualQueue.push({
        step: stepIdx,
        time,
        gateEnd: nextTie ? time + stepDur : time + gateDur,
        gliding: doGlide
      });
    }

    getVisualState() {
      const now = this.ctx ? this.ctx.currentTime : 0;
      while (this._visualQueue.length > 0 && this._visualQueue[0].time <= now) {
        const ev = this._visualQueue.shift();
        this._displayStep = ev.step;
        this._displayGateUntil = ev.gateEnd;
        this._displayGliding = ev.gliding;
      }
      return {
        playing: this.params.playing,
        currentStep: this._displayStep,
        patternLength: this._getPatternLength(),
        gateHigh: this.params.playing && now < this._displayGateUntil,
        gliding: this.params.playing && this._displayGliding && now < this._displayGateUntil
      };
    }

    /** Generate an instant musical C-minor / Phrygian 16-step 303 pattern. */
    randomizePattern() {
      const pool = [36, 36, 36, 39, 41, 43, 46, 48, 48, 51, 55];
      for (let i = 0; i < 16; i++) {
        const note = pool[Math.floor(Math.random() * pool.length)];
        const isRest = i > 0 && Math.random() < 0.16;
        const isTie = !isRest && i > 0 && Math.random() < 0.22;
        const isGlide = !isRest && Math.random() < 0.24;
        const isAccent = !isRest && Math.random() < 0.28;
        this.setParam(`step${i}`, note);
        this.setParam(`rest${i}`, isRest);
        this.setParam(`tie${i}`, isTie);
        this.setParam(`glide${i}`, isGlide);
        this.setParam(`accent${i}`, isAccent);
      }
    }

    /** Subtly mutate 2–3 random steps for live modular jamming. */
    mutatePattern() {
      const len = this._getPatternLength();
      const count = 2 + Math.floor(Math.random() * 2);
      for (let m = 0; m < count; m++) {
        const idx = Math.floor(Math.random() * len);
        const roll = Math.random();
        if (roll < 0.55) {
          const cur = this.params[`step${idx}`];
          const delta = [-12, -5, -2, 2, 3, 5, 7, 12][Math.floor(Math.random() * 8)];
          const next = DSP.quantizeMidi(DSP.clamp(cur + delta, 28, 64), 'minor', 0);
          this.setParam(`step${idx}`, next);
        } else if (roll < 0.72) {
          this.setParam(`glide${idx}`, !this.params[`glide${idx}`]);
        } else if (roll < 0.88) {
          this.setParam(`accent${idx}`, !this.params[`accent${idx}`]);
        } else {
          this.setParam(`rest${idx}`, !this.params[`rest${idx}`]);
        }
      }
    }

    /** Rotate all active steps left (-1) or right (+1). */
    shiftPattern(dir = 1) {
      const len = this._getPatternLength();
      const snap = [];
      for (let i = 0; i < len; i++) {
        snap.push({
          step: this.params[`step${i}`],
          rest: this.params[`rest${i}`],
          tie: this.params[`tie${i}`],
          glide: this.params[`glide${i}`],
          accent: this.params[`accent${i}`]
        });
      }
      for (let i = 0; i < len; i++) {
        const src = snap[(i - dir + len) % len];
        this.setParam(`step${i}`, src.step);
        this.setParam(`rest${i}`, src.rest);
        this.setParam(`tie${i}`, src.tie);
        this.setParam(`glide${i}`, src.glide);
        this.setParam(`accent${i}`, src.accent);
      }
    }

    destroy() {
      this._stopScheduler();
      this.engine.off('powerChange', this._onPowerChange);
      try {
        this.pitchSource.stop();
        this.pitchSource.disconnect();
        this.pitchOut.disconnect();
        this.accentSource.stop();
        this.accentSource.disconnect();
        this.accentOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 10. DISTORTION & WAVEFOLDER (West-Coast Folder + Analog Tube / Fuzz Drive)
  // ---------------------------------------------------------------------------
  class DistortionWavefolderModule extends SynthModule {
    constructor(engine, id, title = 'DRIVE & FOLDER') {
      super(engine, id, 'folder', title);

      this.params = {
        mode: 'fold',      // 'fold' | 'tube' | 'fuzz' | 'dual'
        drive: 0.45,       // 0..1 pre-shaper drive / fold stages
        symmetry: 0.0,     // -1..+1 bipolar DC bias for odd/even harmonics
        tone: 9500,        // 350..16000 Hz post-shaper analog lowpass
        cvAmount: 0.55,    // -1..+1 bipolar attenuverter for FOLD CV IN
        dryWet: 0.85       // 0..1 equal-power dry/wet blend
      };

      this.audioIn = this.ctx.createGain();
      this.audioIn.gain.value = 1.0;

      // Dry parallel path
      this.dryGain = this.ctx.createGain();

      // Voltage-controlled drive stage (allows audio-rate CV modulation of fold depth!)
      this.driveVca = this.ctx.createGain();
      this.cvIn = this.ctx.createGain();
      this.cvIn.connect(this.driveVca.gain);

      // Pre-shaper Symmetry / Bias source (adds even harmonics; stripped cleanly post-shaper)
      this.symSource = this.ctx.createConstantSource();
      this.symSource.offset.value = 0.0;
      this.symSource.start();

      this.shaperSum = this.ctx.createGain();
      this.shaperSum.gain.value = 1.0;

      // 4x oversampled precision waveshaper (minimal aliasing even at multi-fold high pitches)
      this.shaper = this.ctx.createWaveShaper();
      this.shaper.curve = DSP.getShaperCurve(this.params.mode);
      this.shaper.oversample = '4x';

      // Post-shaper DC blocker (removes symmetry DC bias cleanly)
      this.dcBlocker = this.ctx.createBiquadFilter();
      this.dcBlocker.type = 'highpass';
      this.dcBlocker.frequency.value = 24;
      this.dcBlocker.Q.value = 0.707;

      // Post-shaper analog tone lowpass
      this.toneFilter = this.ctx.createBiquadFilter();
      this.toneFilter.type = 'lowpass';
      this.toneFilter.frequency.value = this.params.tone;
      this.toneFilter.Q.value = 0.85;

      // Auto-gain makeup + Wet level
      this.makeupGain = this.ctx.createGain();
      this.wetGain = this.ctx.createGain();

      this.audioOut = this.ctx.createGain();
      this.audioOut.gain.value = 1.0;

      // Live drive/fold activity meter analyser
      this.meterAnalyser = this.ctx.createAnalyser();
      this.meterAnalyser.fftSize = 64;
      this._meterBuf = new Float32Array(64);

      // Wiring: Dry
      this.audioIn.connect(this.dryGain);
      this.dryGain.connect(this.audioOut);

      // Wiring: Wet Shaper Chain
      this.audioIn.connect(this.driveVca);
      this.driveVca.connect(this.shaperSum);
      this.driveVca.connect(this.meterAnalyser);
      this.symSource.connect(this.shaperSum);

      this.shaperSum.connect(this.shaper);
      this.shaper.connect(this.dcBlocker);
      this.dcBlocker.connect(this.toneFilter);
      this.toneFilter.connect(this.makeupGain);
      this.makeupGain.connect(this.wetGain);
      this.wetGain.connect(this.audioOut);

      this._syncShaperParams();

      this.registerPort({
        key: 'audio_in',
        label: 'AUDIO IN',
        direction: 'in',
        signalType: 'audio',
        node: this.audioIn
      });
      this.registerPort({
        key: 'fold_cv',
        label: 'FOLD CV',
        direction: 'in',
        signalType: 'audio',
        node: this.cvIn
      });
      this.registerPort({
        key: 'audio_out',
        label: 'AUDIO OUT',
        direction: 'out',
        signalType: 'audio',
        node: this.audioOut
      });
    }

    _syncShaperParams() {
      const validModes = ['fold', 'tube', 'fuzz', 'dual'];
      if (validModes.includes(this.params.mode)) {
        this.shaper.curve = DSP.getShaperCurve(this.params.mode);
      }

      const d = DSP.clamp(this.params.drive, 0, 1);
      // Pre-scaled drive into WaveShaper [-1, +1] domain
      const baseDrive = 0.12 + Math.pow(d, 1.35) * 0.92;
      this._smoothSet(this.driveVca.gain, baseDrive, 0.012);

      // Auto-compensated makeup gain so timbral folds don't jump wildly in loudness
      const makeup = DSP.lerp(1.22, 0.78, Math.pow(d, 0.65));
      this._smoothSet(this.makeupGain.gain, makeup, 0.015);

      const sym = DSP.clamp(this.params.symmetry, -1, 1);
      this._smoothSet(this.symSource.offset, sym * 0.24, 0.012);

      const tone = DSP.clamp(this.params.tone, 350, 16000);
      this._smoothSet(this.toneFilter.frequency, tone, 0.012);

      const cv = DSP.clamp(this.params.cvAmount, -1, 1);
      this._smoothSet(this.cvIn.gain, cv * 0.85, 0.012);

      const mix = DSP.clamp(this.params.dryWet, 0, 1);
      const dry = Math.cos(mix * Math.PI * 0.5);
      const wet = Math.sin(mix * Math.PI * 0.5);
      this._smoothSet(this.dryGain.gain, dry, 0.012);
      this._smoothSet(this.wetGain.gain, wet, 0.012);
    }

    _applyParam(_key, _value) {
      this._syncShaperParams();
    }

    getVisualState() {
      if (!this.engine.isPowered || !this.meterAnalyser) {
        return { activity: 0, mode: this.params.mode };
      }
      this.meterAnalyser.getFloatTimeDomainData(this._meterBuf);
      let peak = 0;
      for (let i = 0; i < this._meterBuf.length; i++) {
        const a = Math.abs(this._meterBuf[i]);
        if (a > peak) peak = a;
      }
      return {
        activity: DSP.clamp(peak * 1.45, 0, 1),
        mode: this.params.mode
      };
    }

    destroy() {
      try {
        this.symSource.stop();
        this.symSource.disconnect();
        this.audioIn.disconnect();
        this.dryGain.disconnect();
        this.driveVca.disconnect();
        this.cvIn.disconnect();
        this.shaperSum.disconnect();
        this.shaper.disconnect();
        this.dcBlocker.disconnect();
        this.toneFilter.disconnect();
        this.makeupGain.disconnect();
        this.wetGain.disconnect();
        this.audioOut.disconnect();
        this.meterAnalyser.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // Module Catalog & Factory
  // ---------------------------------------------------------------------------
  const MODULE_CATALOG = {
    seq16: {
      type: 'seq16',
      shortName: 'SEQ-16',
      defaultTitle: '16-STEP SEQ',
      hp: 35,
      cls: Sequencer16Module,
      description: '16-Step Sequencer mit Rest, Tie, Glide (Portamento) & Pattern-Länge'
    },
    sequencer: {
      type: 'sequencer',
      shortName: 'SEQ-8',
      defaultTitle: 'CLOCK & 8-STEP SEQ',
      hp: 26,
      cls: SequencerModule,
      description: 'Kompakter 8-Step Pitch & Gate Sequencer'
    },
    vco: {
      type: 'vco',
      shortName: 'VCO',
      defaultTitle: 'VCO',
      hp: 15,
      cls: VcoModule,
      description: 'Oszillator mit 1V/Oct, Linear FM & PWM'
    },
    mixer: {
      type: 'mixer',
      shortName: 'MIX / RING',
      defaultTitle: '4-CH MIX & RING',
      hp: 16,
      cls: MixerRingModModule,
      description: '4-Kanal Audio/CV Mixer & Ringmodulator'
    },
    adsr: {
      type: 'adsr',
      shortName: 'ADSR',
      defaultTitle: 'ADSR ENV',
      hp: 13,
      cls: AdsrModule,
      description: 'ADSR Hüllkurve mit Trigger & Spacebar'
    },
    lfo: {
      type: 'lfo',
      shortName: 'DUAL LFO',
      defaultTitle: 'DUAL LFO',
      hp: 17,
      cls: DualLfoModule,
      description: 'Zwei unabhängige LFOs mit 4 Wellenformen'
    },
    vcf: {
      type: 'vcf',
      shortName: 'VCF',
      defaultTitle: 'MULTIMODE VCF',
      hp: 14,
      cls: VcfModule,
      description: 'LP/HP/BP Filter mit Bipolar-Attenuverter'
    },
    folder: {
      type: 'folder',
      shortName: 'DRIVE / FOLD',
      defaultTitle: 'DRIVE & FOLDER',
      hp: 14,
      cls: DistortionWavefolderModule,
      description: 'West-Coast Wavefolder & Analog Tube/Fuzz Distortion mit Fold-CV'
    },
    vca: {
      type: 'vca',
      shortName: 'DUAL VCA',
      defaultTitle: 'DUAL VCA',
      hp: 13,
      cls: DualVcaModule,
      description: 'Zweifacher spannungsgesteuerter Verstärker'
    },
    fx: {
      type: 'fx',
      shortName: 'STEREO FX',
      defaultTitle: 'DELAY & REVERB',
      hp: 14,
      cls: StereoFxModule,
      description: 'Stereo Ping-Pong Delay & Convolver Reverb'
    },
    master: {
      type: 'master',
      shortName: 'SCOPE OUT',
      defaultTitle: 'SCOPE & MASTER',
      hp: 17,
      cls: MasterScopeModule,
      description: 'Echtzeit-Oszilloskop, Master-Volume & Limiter'
    }
  };

  function createModule(engine, type, id, title) {
    const spec = MODULE_CATALOG[type];
    if (!spec) {
      throw new Error(`Unbekannter Modultyp: ${type}`);
    }
    return new spec.cls(engine, id, title || spec.defaultTitle);
  }

  Eurorack.SynthModule = SynthModule;
  Eurorack.SequencerModule = SequencerModule;
  Eurorack.Sequencer16Module = Sequencer16Module;
  Eurorack.VcoModule = VcoModule;
  Eurorack.MixerRingModModule = MixerRingModModule;
  Eurorack.AdsrModule = AdsrModule;
  Eurorack.DualLfoModule = DualLfoModule;
  Eurorack.VcfModule = VcfModule;
  Eurorack.DistortionWavefolderModule = DistortionWavefolderModule;
  Eurorack.DualVcaModule = DualVcaModule;
  Eurorack.StereoFxModule = StereoFxModule;
  Eurorack.MasterScopeModule = MasterScopeModule;
  Eurorack.MODULE_CATALOG = MODULE_CATALOG;
  Eurorack.createModule = createModule;
})(window);
