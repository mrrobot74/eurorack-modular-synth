'use strict';

/**
 * modules-pro.js
 * Pro & Cult Eurorack DSP Expansion Modules (strictly decoupled from DOM & SVG):
 *  - ResonatorPluckModule  (Modal Physical Modeling: Plucked String / Bell / Marimba)
 *  - SuperChordModule      (5-Voice SuperSaw / 4-Voice Poly Chord / Vocal Formant VCO)
 *  - MathsModule           (Dual Cycling Function Generator + EOC Gates + CV Sum Bus)
 *  - ChorusPhaserModule    (Stereo BBD Ensemble Chorus + 6-Stage Allpass Analog Phaser)
 *  - LogicPanModule        (Boolean Gate Logic AND/OR/XOR + VC Stereo Auto-Panner)
 *  - SamplerModule         (Drag-and-Drop / Built-In Sample Slicer with Pitch CV & Reverse)
 *  - ExtMicModule          (Live Microphone / Instrument Preamp + Envelope Follower CV)
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});
  const { SynthModule, DSP, MODULE_CATALOG } = Eurorack;

  // ---------------------------------------------------------------------------
  // 17. PHYSICAL MODELING RESONATOR (Mutable Instruments Rings Inspired)
  // ---------------------------------------------------------------------------
  class ResonatorPluckModule extends SynthModule {
    constructor(engine, id, title = 'RESONATOR') {
      super(engine, id, 'resonator', title);

      this.params = {
        model: 'string',   // 'string' | 'bell' | 'marimba'
        tune: 0,           // -24..+24 semitones around C3
        damping: 0.65,     // 0.08..1.0 decay / resonance Q
        brightness: 0.62,  // 0..1 harmonic brightness
        structure: 0.25    // 0..1 partial spread / stiffness
      };

      this.baseFreqC3 = DSP.midiToFreq(48);

      // Pitch CV sampling input (1V/Oct)
      this.pitchCvIn = this.ctx.createGain();
      this.pitchAnalyser = this.ctx.createAnalyser();
      this.pitchAnalyser.fftSize = 64;
      this._pitchBuf = new Float32Array(64);
      this.pitchCvIn.connect(this.pitchAnalyser);

      // External Audio Exciter Input (drives the continuous 4-band modal resonator bank!)
      this.exciteIn = this.ctx.createGain();
      this.exciteIn.gain.value = 0.65;

      // 4-Partial Modal Bandpass Resonator Bank for continuous external excitation
      this.modalFilters = [];
      this.modalGains = [];
      this.audioOut = this.ctx.createGain();
      this.audioOut.gain.value = 0.9;

      for (let i = 0; i < 4; i++) {
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = this.baseFreqC3 * (i + 1);
        bp.Q.value = 28;
        const g = this.ctx.createGain();
        g.gain.value = 0.7 / (i + 1);
        this.exciteIn.connect(bp);
        bp.connect(g);
        g.connect(this.audioOut);
        this.modalFilters.push(bp);
        this.modalGains.push(g);
      }

      this._strumFlashUntil = 0;
      this._lastFreq = this.baseFreqC3;

      this.registerPort({ key: 'pitch_in',  label: 'PITCH CV',  direction: 'in',  signalType: 'audio', node: this.pitchCvIn });
      this.registerPort({
        key: 'strum_in',
        label: 'STRUM IN',
        direction: 'in',
        signalType: 'gate',
        node: null,
        gateHandlers: {
          onGateOn: (time) => this.strum(time),
          onGateOff: () => {}
        }
      });
      this.registerPort({ key: 'excite_in', label: 'EXCITE IN', direction: 'in',  signalType: 'audio', node: this.exciteIn });
      this.registerPort({ key: 'audio_out', label: 'AUDIO OUT', direction: 'out', signalType: 'audio', node: this.audioOut });

      this._syncModalBank(this.baseFreqC3);
    }

    _getPartialRatios() {
      const s = DSP.clamp(this.params.structure, 0, 1);
      if (this.params.model === 'bell') {
        return [1.0, 2.756 + s * 0.45, 5.404 + s * 0.9, 8.93 + s * 1.4];
      }
      if (this.params.model === 'marimba') {
        return [1.0, 3.98 + s * 0.3, 9.2 + s * 0.8, 2.0 + s * 0.15];
      }
      // String: harmonic series with subtle realistic stiffness detuning
      return [1.0, 2.0 + s * 0.04, 3.0 + s * 0.11, 4.0 + s * 0.22];
    }

    _readPitchFreq() {
      let volts = 0;
      if (this.engine.getPortConnections(this.getPortId('pitch_in')).length > 0) {
        this.pitchAnalyser.getFloatTimeDomainData(this._pitchBuf);
        volts = DSP.clamp(this._pitchBuf[0], -3.0, 4.0);
      }
      const semi = this.params.tune + volts * 12;
      return DSP.clamp(this.baseFreqC3 * Math.pow(2, semi / 12), 42, 2600);
    }

    _syncModalBank(f0) {
      const ratios = this._getPartialRatios();
      const bright = DSP.clamp(this.params.brightness, 0, 1);
      const damp = DSP.clamp(this.params.damping, 0.08, 1);
      const qBase = 14 + damp * 42;
      const nyquist = this.ctx.sampleRate * 0.45;

      for (let i = 0; i < 4; i++) {
        const freq = Math.min(nyquist, f0 * ratios[i]);
        this._smoothSet(this.modalFilters[i].frequency, freq, 0.015);
        this._smoothSet(this.modalFilters[i].Q, qBase, 0.015);
        const amp = i === 0 ? 1.0 : Math.pow(0.25 + bright * 0.65, i);
        this._smoothSet(this.modalGains[i].gain, amp * 1.1, 0.015);
      }
    }

    _applyParam() {
      this._syncModalBank(this._lastFreq);
    }

    /** Strike/pluck the physical resonator with a short mallet/plectrum transient + modal partials. */
    strum(time) {
      if (this._destroyed || !this.ctx || this.ctx.state !== 'running') return;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const f0 = this._readPitchFreq();
      this._lastFreq = f0;
      this._syncModalBank(f0);

      const ratios = this._getPartialRatios();
      const damp = DSP.clamp(this.params.damping, 0.08, 1);
      const bright = DSP.clamp(this.params.brightness, 0, 1);
      const baseDecay = 0.14 + Math.pow(damp, 1.7) * 2.4;
      const nyquist = this.ctx.sampleRate * 0.45;

      // 1. Short plectrum / mallet noise impulse
      const mallet = this.ctx.createBufferSource();
      mallet.buffer = this.engine.whiteNoiseBuffer;
      const mFilt = this.ctx.createBiquadFilter();
      mFilt.type = 'bandpass';
      mFilt.frequency.value = Math.min(nyquist, f0 * (1.8 + bright * 5.0));
      mFilt.Q.value = 1.6;
      const mEnv = this.ctx.createGain();
      const impDur = this.params.model === 'marimba' ? 0.014 : 0.022;
      mEnv.gain.setValueAtTime(0.0001, t);
      mEnv.gain.linearRampToValueAtTime(0.26 + bright * 0.25, t + 0.002);
      mEnv.gain.exponentialRampToValueAtTime(0.0008, t + impDur);
      mallet.connect(mFilt);
      mFilt.connect(mEnv);
      mEnv.connect(this.audioOut);
      mallet.start(t, Math.random() * 2.0, impDur + 0.02);
      mallet.onended = () => {
        try { mallet.disconnect(); mFilt.disconnect(); mEnv.disconnect(); } catch (_e) {}
      };

      // 2. 4-Partial Modal Physical Resonant Body
      const isString = this.params.model === 'string';
      for (let i = 0; i < 4; i++) {
        const pf = f0 * ratios[i];
        if (pf >= nyquist) continue;
        const pDecay = baseDecay / Math.pow(i + 1, isString ? 0.85 : 0.65);
        const pAmp = (i === 0 ? 0.42 : 0.36 * Math.pow(0.22 + bright * 0.62, i));

        const osc = this.ctx.createOscillator();
        osc.type = isString && i === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(pf, t);

        const env = this.ctx.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(pAmp, t + 0.003 + i * 0.001);
        env.gain.exponentialRampToValueAtTime(0.0007, t + pDecay);

        osc.connect(env);
        env.connect(this.audioOut);
        osc.start(t);
        osc.stop(t + pDecay + 0.03);
        osc.onended = () => {
          try { osc.disconnect(); env.disconnect(); } catch (_e) {}
        };
      }

      const delayMs = Math.max(0, (t - this.ctx.currentTime) * 1000);
      setTimeout(() => { this._strumFlashUntil = performance.now() + 100; }, delayMs);
    }

    getVisualState() {
      return { strumFlash: performance.now() < this._strumFlashUntil };
    }

    destroy() {
      try {
        this.pitchCvIn.disconnect();
        this.pitchAnalyser.disconnect();
        this.exciteIn.disconnect();
        this.modalFilters.forEach((f) => f.disconnect());
        this.modalGains.forEach((g) => g.disconnect());
        this.audioOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 18. SUPERSAW, CHORD & FORMANT VCO (Plaits / JP-8000 Inspired)
  // ---------------------------------------------------------------------------
  class SuperChordModule extends SynthModule {
    constructor(engine, id, title = 'SUPER / CHORD') {
      super(engine, id, 'chord_vco', title);

      this.params = {
        mode: 'chord',   // 'supersaw' | 'chord' | 'formant'
        coarse: 0,       // -24..+24 semitones
        morph: 0.62,     // 0..1 (Detune spread | Chord select | Vowel A-E-I-O-U)
        cvAmount: 0.45,  // -1..+1 bipolar MORPH CV attenuverter
        level: 0.78      // 0..1 output level
      };

      this.baseFreqC3 = DSP.midiToFreq(48);

      // Pitch CV input (1V/Oct => 1200 cents)
      this.pitchCvIn = this.ctx.createGain();
      this.pitchCvIn.gain.value = 1200;

      // Morph CV input (sampled in audio-timer for smooth chord/formant/detune modulation)
      this.morphCvIn = this.ctx.createGain();
      this.morphAnalyser = this.ctx.createAnalyser();
      this.morphAnalyser.fftSize = 64;
      this._morphBuf = new Float32Array(64);
      this.morphCvIn.connect(this.morphAnalyser);

      // 5 stereo-panned oscillators (used across all 3 modes!)
      this.oscs = [];
      this.panners = [];
      this.voiceGains = [];
      const panSpread = [0.0, -0.75, 0.75, -0.38, 0.38];

      this.directBus = this.ctx.createGain();
      this.directBus.channelCount = 2;
      this.directBus.channelCountMode = 'explicit';

      // Dual parallel vocal Formant filters (F1 + F2) for FORMANT mode
      this.formantIn = this.ctx.createGain();
      this.formantF1 = this.ctx.createBiquadFilter();
      this.formantF1.type = 'bandpass';
      this.formantF1.Q.value = 5.5;
      this.formantF2 = this.ctx.createBiquadFilter();
      this.formantF2.type = 'bandpass';
      this.formantF2.Q.value = 7.0;
      this.formantBus = this.ctx.createGain();

      this.formantIn.connect(this.formantF1);
      this.formantIn.connect(this.formantF2);
      this.formantF1.connect(this.formantBus);
      this.formantF2.connect(this.formantBus);

      this.outGain = this.ctx.createGain();
      this.outGain.channelCount = 2;
      this.outGain.channelCountMode = 'explicit';

      this.directBus.connect(this.outGain);
      this.formantBus.connect(this.outGain);

      for (let i = 0; i < 5; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = this.baseFreqC3;

        const g = this.ctx.createGain();
        g.gain.value = 0.22;

        const pan = this.ctx.createStereoPanner();
        pan.pan.value = panSpread[i];

        osc.connect(g);
        g.connect(pan);
        pan.connect(this.directBus);
        if (i < 2) {
          g.connect(this.formantIn);
        }

        this.pitchCvIn.connect(osc.detune);
        osc.start();

        this.oscs.push(osc);
        this.voiceGains.push(g);
        this.panners.push(pan);
      }

      this._currentLabel = 'MIN7';
      this._syncVoices(this.params.morph);

      // Lightweight 30Hz CV modulation poll for MORPH CV IN
      this._cvTimer = setInterval(() => {
        if (this._destroyed || !this.engine.isPowered) return;
        if (this.engine.getPortConnections(this.getPortId('morph_cv')).length === 0) return;
        this.morphAnalyser.getFloatTimeDomainData(this._morphBuf);
        const cv = this._morphBuf[0] * DSP.clamp(this.params.cvAmount, -1, 1);
        const effMorph = DSP.clamp(this.params.morph + cv * 0.55, 0, 1);
        this._syncVoices(effMorph);
      }, 33);

      this.registerPort({ key: 'pitch_in',  label: 'PITCH CV',   direction: 'in',  signalType: 'audio', node: this.pitchCvIn });
      this.registerPort({ key: 'morph_cv',  label: 'MORPH CV',   direction: 'in',  signalType: 'audio', node: this.morphCvIn });
      this.registerPort({ key: 'audio_out', label: 'STEREO OUT', direction: 'out', signalType: 'audio', node: this.outGain });
    }

    _syncVoices(effMorph) {
      const m = DSP.clamp(effMorph, 0, 1);
      const baseF = this.baseFreqC3 * Math.pow(2, this.params.coarse / 12);
      const mode = this.params.mode;

      this._smoothSet(this.outGain.gain, DSP.clamp(this.params.level, 0, 1) * 0.95, 0.015);

      if (mode === 'supersaw') {
        const detuneCents = [0, -1, 1, -0.48, 0.48].map((s) => s * (4 + m * 46));
        for (let i = 0; i < 5; i++) {
          this.oscs[i].type = 'sawtooth';
          this._smoothSet(this.oscs[i].frequency, baseF, 0.01);
          this._smoothSet(this.oscs[i].detune, detuneCents[i], 0.015);
          this._smoothSet(this.voiceGains[i].gain, i === 0 ? 0.28 : 0.19, 0.015);
        }
        this._smoothSet(this.directBus.gain, 1.0, 0.015);
        this._smoothSet(this.formantBus.gain, 0.0, 0.015);
        this._currentLabel = `DET ${Math.round(m * 100)}%`;
      } else if (mode === 'chord') {
        const chords = DSP.CHORDS;
        const idx = Math.min(chords.length - 1, Math.floor(m * chords.length));
        const chord = chords[idx];
        const semi = chord.semi;
        for (let i = 0; i < 5; i++) {
          this.oscs[i].type = i === 4 ? 'triangle' : 'sawtooth';
          const st = i < 4 ? semi[i] : 0;
          const vf = baseF * Math.pow(2, st / 12);
          this._smoothSet(this.oscs[i].frequency, vf, 0.014);
          this._smoothSet(this.oscs[i].detune, (i - 2) * 3.5, 0.014);
          this._smoothSet(this.voiceGains[i].gain, i < 4 ? 0.21 : 0.14, 0.015);
        }
        this._smoothSet(this.directBus.gain, 1.0, 0.015);
        this._smoothSet(this.formantBus.gain, 0.0, 0.015);
        this._currentLabel = chord.name;
      } else {
        // FORMANT vocal morph A -> E -> I -> O -> U
        const vowels = DSP.FORMANTS;
        const pos = m * (vowels.length - 1);
        const i0 = Math.floor(pos);
        const i1 = Math.min(vowels.length - 1, i0 + 1);
        const frac = pos - i0;
        const f1 = DSP.lerp(vowels[i0].f1, vowels[i1].f1, frac);
        const f2 = DSP.lerp(vowels[i0].f2, vowels[i1].f2, frac);

        for (let i = 0; i < 5; i++) {
          this.oscs[i].type = 'sawtooth';
          this._smoothSet(this.oscs[i].frequency, baseF, 0.01);
          this._smoothSet(this.oscs[i].detune, i === 0 ? -5 : 5, 0.01);
          this._smoothSet(this.voiceGains[i].gain, i < 2 ? 0.55 : 0.0, 0.015);
        }
        this._smoothSet(this.formantF1.frequency, f1, 0.018);
        this._smoothSet(this.formantF2.frequency, f2, 0.018);
        this._smoothSet(this.directBus.gain, 0.0, 0.015);
        this._smoothSet(this.formantBus.gain, 2.2, 0.015);
        this._currentLabel = `VOWEL ${vowels[Math.round(pos)].name}`;
      }
    }

    _applyParam() {
      this._syncVoices(this.params.morph);
    }

    getVisualState() {
      return { badge: this._currentLabel };
    }

    destroy() {
      clearInterval(this._cvTimer);
      try {
        this.oscs.forEach((o) => { o.stop(); o.disconnect(); });
        this.voiceGains.forEach((g) => g.disconnect());
        this.panners.forEach((p) => p.disconnect());
        this.pitchCvIn.disconnect();
        this.morphCvIn.disconnect();
        this.morphAnalyser.disconnect();
        this.directBus.disconnect();
        this.formantIn.disconnect();
        this.formantF1.disconnect();
        this.formantF2.disconnect();
        this.formantBus.disconnect();
        this.outGain.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 19. DUAL FUNCTION GENERATOR (Make Noise MATHS Inspired: Cycle + EOC + Sum)
  // ---------------------------------------------------------------------------
  class MathsModule extends SynthModule {
    constructor(engine, id, title = 'DUAL MATHS') {
      super(engine, id, 'maths', title);

      this.params = {
        rise1: 0.08,    // 0.004..3.0 s
        fall1: 0.42,    // 0.006..3.5 s
        cycle1: false,
        atten1: 0.75,   // -1..+1 for SUM bus
        rise2: 0.25,
        fall2: 0.65,
        cycle2: false,
        atten2: -0.5
      };

      this.channels = [this._createChannel(1), this._createChannel(2)];

      // CV Sum Bus: Out = Ch1 * atten1 + Ch2 * atten2
      this.sumOut = this.ctx.createGain();
      this.sumOut.gain.value = 1.0;

      this.channels.forEach((ch) => {
        ch.attenGain.connect(this.sumOut);
      });

      this.registerPort({
        key: 'trig1_in', label: 'TRIG 1', direction: 'in', signalType: 'gate',
        gateHandlers: { onGateOn: (t) => this.triggerChannel(0, t), onGateOff: () => {} }
      });
      this.registerPort({
        key: 'trig2_in', label: 'TRIG 2', direction: 'in', signalType: 'gate',
        gateHandlers: { onGateOn: (t) => this.triggerChannel(1, t), onGateOff: () => {} }
      });
      this.registerPort({ key: 'out1',     label: 'CH 1 CV',  direction: 'out', signalType: 'audio', node: this.channels[0].out });
      this.registerPort({ key: 'out2',     label: 'CH 2 CV',  direction: 'out', signalType: 'audio', node: this.channels[1].out });
      this.registerPort({ key: 'sum_out',  label: 'SUM CV',   direction: 'out', signalType: 'audio', node: this.sumOut });
      this.registerPort({ key: 'eoc1_out', label: 'EOC 1',    direction: 'out', signalType: 'gate',  node: null });
      this.registerPort({ key: 'eoc2_out', label: 'EOC 2',    direction: 'out', signalType: 'gate',  node: null });

      this._onPowerChange = (powered) => {
        if (powered) {
          if (this.params.cycle1) this.triggerChannel(0, this.ctx.currentTime);
          if (this.params.cycle2) this.triggerChannel(1, this.ctx.currentTime);
        } else {
          this._clearTimers();
        }
      };
      this.engine.on('powerChange', this._onPowerChange);
    }

    _createChannel(num) {
      const src = this.ctx.createConstantSource();
      src.offset.value = 0.0;
      const out = this.ctx.createGain();
      const attenGain = this.ctx.createGain();
      attenGain.gain.value = this.params[`atten${num}`];
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 64;

      src.connect(out);
      out.connect(attenGain);
      out.connect(analyser);
      src.start();

      return {
        num,
        src,
        out,
        attenGain,
        analyser,
        buf: new Float32Array(64),
        eocTimer: null
      };
    }

    triggerChannel(idx, time) {
      if (this._destroyed || !this.ctx) return;
      const ch = this.channels[idx];
      const n = ch.num;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);
      const rise = DSP.clamp(this.params[`rise${n}`], 0.004, 3.0);
      const fall = DSP.clamp(this.params[`fall${n}`], 0.006, 3.5);

      const param = ch.src.offset;
      DSP.anchorParam(param, t);
      param.linearRampToValueAtTime(1.0, t + rise);
      param.linearRampToValueAtTime(0.0, t + rise + fall);

      if (ch.eocTimer !== null) clearTimeout(ch.eocTimer);
      const totalMs = Math.max(15, (t - this.ctx.currentTime + rise + fall) * 1000);
      ch.eocTimer = setTimeout(() => {
        ch.eocTimer = null;
        if (this._destroyed || !this.engine.isPowered) return;
        const eocPort = this.getPortId(`eoc${n}_out`);
        this.engine.gateBus.triggerGate(eocPort, this.ctx.currentTime, 0.025);
        if (this.params[`cycle${n}`]) {
          this.triggerChannel(idx, this.ctx.currentTime);
        }
      }, totalMs);
    }

    _applyParam(key, value) {
      if (key === 'atten1') this._smoothSet(this.channels[0].attenGain.gain, DSP.clamp(value, -1, 1), 0.012);
      else if (key === 'atten2') this._smoothSet(this.channels[1].attenGain.gain, DSP.clamp(value, -1, 1), 0.012);
      else if (key === 'cycle1' && value && this.engine.isPowered) this.triggerChannel(0, this.ctx.currentTime);
      else if (key === 'cycle2' && value && this.engine.isPowered) this.triggerChannel(1, this.ctx.currentTime);
    }

    _clearTimers() {
      for (const ch of this.channels) {
        if (ch.eocTimer !== null) {
          clearTimeout(ch.eocTimer);
          ch.eocTimer = null;
        }
      }
    }

    getVisualState() {
      this.channels[0].analyser.getFloatTimeDomainData(this.channels[0].buf);
      this.channels[1].analyser.getFloatTimeDomainData(this.channels[1].buf);
      return {
        lvl1: DSP.clamp(this.channels[0].buf[0], 0, 1),
        lvl2: DSP.clamp(this.channels[1].buf[0], 0, 1)
      };
    }

    destroy() {
      this._clearTimers();
      this.engine.off('powerChange', this._onPowerChange);
      try {
        for (const ch of this.channels) {
          ch.src.stop();
          ch.src.disconnect();
          ch.out.disconnect();
          ch.attenGain.disconnect();
          ch.analyser.disconnect();
        }
        this.sumOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 20. ANALOG STEREO CHORUS (Juno-60) & 6-STAGE PHASER (Small Stone)
  // ---------------------------------------------------------------------------
  class ChorusPhaserModule extends SynthModule {
    constructor(engine, id, title = 'CHORUS / PHAS') {
      super(engine, id, 'chorus', title);

      this.params = {
        mode: 'chorus',  // 'chorus' | 'phaser'
        rate: 0.55,      // 0.08..7.5 Hz
        depth: 0.65,     // 0..1
        feedback: 0.35,  // 0..0.82
        dryWet: 0.52     // 0..1
      };

      this.audioIn = this.ctx.createGain();
      this.dryGain = this.ctx.createGain();
      this.audioOut = this.ctx.createGain();
      this.audioOut.channelCount = 2;
      this.audioOut.channelCountMode = 'explicit';

      // Shared modulation LFO
      this.lfo = this.ctx.createOscillator();
      this.lfo.type = 'sine';
      this.lfo.frequency.value = this.params.rate;
      this.lfo.start();

      // --- Branch A: Stereo BBD Chorus ---
      this.chorusDelayL = this.ctx.createDelay(0.08);
      this.chorusDelayR = this.ctx.createDelay(0.08);
      this.chorusDelayL.delayTime.value = 0.014;
      this.chorusDelayR.delayTime.value = 0.019;

      this.chorusModL = this.ctx.createGain();
      this.chorusModR = this.ctx.createGain();
      this.lfo.connect(this.chorusModL);
      this.lfo.connect(this.chorusModR);
      this.chorusModL.connect(this.chorusDelayL.delayTime);
      this.chorusModR.connect(this.chorusDelayR.delayTime);

      this.chorusFbL = this.ctx.createGain();
      this.chorusFbR = this.ctx.createGain();
      this.chorusDelayL.connect(this.chorusFbL);
      this.chorusFbL.connect(this.chorusDelayL);
      this.chorusDelayR.connect(this.chorusFbR);
      this.chorusFbR.connect(this.chorusDelayR);

      this.chorusMerger = this.ctx.createChannelMerger(2);
      this.chorusDelayL.connect(this.chorusMerger, 0, 0);
      this.chorusDelayR.connect(this.chorusMerger, 0, 1);
      this.chorusWet = this.ctx.createGain();
      this.chorusMerger.connect(this.chorusWet);

      this.audioIn.connect(this.chorusDelayL);
      this.audioIn.connect(this.chorusDelayR);

      // --- Branch B: 6-Stage Allpass Analog Phaser ---
      this.phaserStages = [];
      this.phaserModGain = this.ctx.createGain();
      this.lfo.connect(this.phaserModGain);

      this.phaserSum = this.ctx.createGain();
      this.audioIn.connect(this.phaserSum);
      let prev = this.phaserSum;
      for (let i = 0; i < 6; i++) {
        const ap = this.ctx.createBiquadFilter();
        ap.type = 'allpass';
        ap.frequency.value = 720 + i * 240;
        ap.Q.value = 0.7;
        this.phaserModGain.connect(ap.frequency);
        prev.connect(ap);
        prev = ap;
        this.phaserStages.push(ap);
      }
      this.phaserFb = this.ctx.createGain();
      prev.connect(this.phaserFb);
      this.phaserFb.connect(this.phaserSum);

      // Stereo phase inversion for liquid wide stereo swirl
      this.phaserInvR = this.ctx.createGain();
      this.phaserInvR.gain.value = -1.0;
      this.phaserMerger = this.ctx.createChannelMerger(2);
      prev.connect(this.phaserMerger, 0, 0);
      prev.connect(this.phaserInvR);
      this.phaserInvR.connect(this.phaserMerger, 0, 1);

      this.phaserWet = this.ctx.createGain();
      this.phaserMerger.connect(this.phaserWet);

      // Final Dry + Wet Sum
      this.audioIn.connect(this.dryGain);
      this.dryGain.connect(this.audioOut);
      this.chorusWet.connect(this.audioOut);
      this.phaserWet.connect(this.audioOut);

      this._syncParams();

      this.registerPort({ key: 'audio_in',  label: 'AUDIO IN',   direction: 'in',  signalType: 'audio', node: this.audioIn });
      this.registerPort({ key: 'audio_out', label: 'STEREO OUT', direction: 'out', signalType: 'audio', node: this.audioOut });
    }

    _syncParams() {
      const rate = DSP.clamp(this.params.rate, 0.08, 7.5);
      const depth = DSP.clamp(this.params.depth, 0, 1);
      const fb = DSP.clamp(this.params.feedback, 0, 0.82);
      const dw = DSP.clamp(this.params.dryWet, 0, 1);
      const isChorus = this.params.mode === 'chorus';

      this._smoothSet(this.lfo.frequency, rate, 0.02);
      this._smoothSet(this.chorusModL.gain, depth * 0.0055, 0.02);
      this._smoothSet(this.chorusModR.gain, -depth * 0.0062, 0.02); // inverted stereo phase!
      this._smoothSet(this.chorusFbL.gain, fb * 0.45, 0.02);
      this._smoothSet(this.chorusFbR.gain, fb * 0.45, 0.02);

      this._smoothSet(this.phaserModGain.gain, depth * 580, 0.02);
      this._smoothSet(this.phaserFb.gain, fb * 0.72, 0.02);

      const dry = Math.cos(dw * Math.PI * 0.5);
      const wet = Math.sin(dw * Math.PI * 0.5);
      this._smoothSet(this.dryGain.gain, isChorus ? dry : Math.max(0.55, dry), 0.015);
      this._smoothSet(this.chorusWet.gain, isChorus ? wet : 0.0, 0.015);
      this._smoothSet(this.phaserWet.gain, isChorus ? 0.0 : wet * 0.9, 0.015);
    }

    _applyParam() {
      this._syncParams();
    }

    destroy() {
      try {
        this.lfo.stop();
        this.lfo.disconnect();
        this.audioIn.disconnect();
        this.dryGain.disconnect();
        this.chorusDelayL.disconnect();
        this.chorusDelayR.disconnect();
        this.chorusModL.disconnect();
        this.chorusModR.disconnect();
        this.chorusFbL.disconnect();
        this.chorusFbR.disconnect();
        this.chorusMerger.disconnect();
        this.chorusWet.disconnect();
        this.phaserSum.disconnect();
        this.phaserStages.forEach((p) => p.disconnect());
        this.phaserModGain.disconnect();
        this.phaserFb.disconnect();
        this.phaserInvR.disconnect();
        this.phaserMerger.disconnect();
        this.phaserWet.disconnect();
        this.audioOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 21. BOOLEAN GATE LOGIC (AND / OR / XOR) & VC STEREO AUTO-PANNER
  // ---------------------------------------------------------------------------
  class LogicPanModule extends SynthModule {
    constructor(engine, id, title = 'LOGIC & PAN') {
      super(engine, id, 'logic_pan', title);

      this.params = {
        logicOp: 'xor',  // 'and' | 'or' | 'xor'
        pan: 0.0,        // -1..+1 base pan
        panCv: 0.8       // -1..+1 bipolar PAN CV attenuverter
      };

      this._aStart = -1;
      this._aEnd = -1;
      this._bStart = -1;
      this._bEnd = -1;
      this._lastOutTime = -1;
      this._ledAFlashUntil = 0;
      this._ledBFlashUntil = 0;
      this._ledOutFlashUntil = 0;

      // VC Stereo Auto-Panner
      this.audioIn = this.ctx.createGain();
      this.panner = this.ctx.createStereoPanner();
      this.panner.pan.value = this.params.pan;
      this.panCvIn = this.ctx.createGain();
      this.panCvIn.gain.value = this.params.panCv;

      this.audioIn.connect(this.panner);
      this.panCvIn.connect(this.panner.pan);

      this.registerPort({
        key: 'gate_a', label: 'GATE A', direction: 'in', signalType: 'gate',
        gateHandlers: {
          onGateOn: (t) => {
            const ts = Math.max(this.ctx.currentTime, t || this.ctx.currentTime);
            this._aStart = ts;
            this._aEnd = ts + 0.08;
            this._scheduleLed('A', ts);
            this._evalLogicAt(ts);
          },
          onGateOff: (t) => {
            const ts = Math.max(this.ctx.currentTime, t || this.ctx.currentTime);
            if (ts > this._aStart) this._aEnd = ts;
          }
        }
      });
      this.registerPort({
        key: 'gate_b', label: 'GATE B', direction: 'in', signalType: 'gate',
        gateHandlers: {
          onGateOn: (t) => {
            const ts = Math.max(this.ctx.currentTime, t || this.ctx.currentTime);
            this._bStart = ts;
            this._bEnd = ts + 0.08;
            this._scheduleLed('B', ts);
            this._evalLogicAt(ts);
          },
          onGateOff: (t) => {
            const ts = Math.max(this.ctx.currentTime, t || this.ctx.currentTime);
            if (ts > this._bStart) this._bEnd = ts;
          }
        }
      });
      this.registerPort({ key: 'logic_out', label: 'LOGIC OUT', direction: 'out', signalType: 'gate',  node: null });
      this.registerPort({ key: 'audio_in',  label: 'AUDIO IN',  direction: 'in',  signalType: 'audio', node: this.audioIn });
      this.registerPort({ key: 'pan_cv',    label: 'PAN CV',    direction: 'in',  signalType: 'audio', node: this.panCvIn });
      this.registerPort({ key: 'audio_out', label: 'PAN OUT',   direction: 'out', signalType: 'audio', node: this.panner });
    }

    _scheduleLed(which, audioTime) {
      const delayMs = Math.max(0, (audioTime - this.ctx.currentTime) * 1000);
      setTimeout(() => {
        const until = performance.now() + 95;
        if (which === 'A') this._ledAFlashUntil = until;
        else if (which === 'B') this._ledBFlashUntil = until;
        else this._ledOutFlashUntil = until;
      }, delayMs);
    }

    _evalLogicAt(time) {
      // Evaluate scheduled Gate A and Gate B overlap windows at timestamp `time`
      const aHigh = time >= this._aStart - 0.008 && time <= this._aEnd + 0.004;
      const bHigh = time >= this._bStart - 0.008 && time <= this._bEnd + 0.004;
      const op = this.params.logicOp;
      const hit = op === 'and'
        ? (aHigh && bHigh)
        : op === 'or'
          ? (aHigh || bHigh)
          : (aHigh !== bHigh);

      if (hit && Math.abs(time - this._lastOutTime) > 0.015) {
        this._lastOutTime = time;
        this.engine.gateBus.triggerGate(this.getPortId('logic_out'), time, 0.055);
        this._scheduleLed('OUT', time);
      }
    }

    _applyParam(key, value) {
      if (key === 'pan') this._smoothSet(this.panner.pan, DSP.clamp(value, -1, 1), 0.012);
      else if (key === 'panCv') this._smoothSet(this.panCvIn.gain, DSP.clamp(value, -1, 1), 0.012);
    }

    getVisualState() {
      const now = performance.now();
      return {
        a: now < this._ledAFlashUntil,
        b: now < this._ledBFlashUntil,
        out: now < this._ledOutFlashUntil
      };
    }

    destroy() {
      try {
        this.audioIn.disconnect();
        this.panCvIn.disconnect();
        this.panner.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 22. SAMPLE SLICER (Built-In Studio Banks + Drag-and-Drop WAV/MP3 + Reverse)
  // ---------------------------------------------------------------------------
  class SamplerModule extends SynthModule {
    constructor(engine, id, title = 'SAMPLE SLICER') {
      super(engine, id, 'sampler', title);

      this.params = {
        bank: 'break',   // 'break' | 'chord' | 'vocal' | 'custom'
        start: 0.0,      // 0..0.90 normalized slice start offset
        pitch: 0,        // -12..+12 semitones
        decay: 0.45,     // 0.05..2.0 s
        reverse: false
      };

      this._customBuffer = null;
      this._customName = '';
      this._reversedCache = new WeakMap();
      this._activeSources = new Set();
      this._trigFlashUntil = 0;

      // Pitch CV input
      this.pitchCvIn = this.ctx.createGain();
      this.pitchAnalyser = this.ctx.createAnalyser();
      this.pitchAnalyser.fftSize = 64;
      this._pitchBuf = new Float32Array(64);
      this.pitchCvIn.connect(this.pitchAnalyser);

      this.audioOut = this.ctx.createGain();
      this.audioOut.gain.value = 0.92;

      this.registerPort({
        key: 'trig_in', label: 'TRIG IN', direction: 'in', signalType: 'gate',
        gateHandlers: { onGateOn: (t) => this.triggerSlice(t), onGateOff: () => {} }
      });
      this.registerPort({ key: 'pitch_in',  label: 'PITCH CV',  direction: 'in',  signalType: 'audio', node: this.pitchCvIn });
      this.registerPort({ key: 'audio_out', label: 'AUDIO OUT', direction: 'out', signalType: 'audio', node: this.audioOut });
    }

    getActiveBuffer() {
      if (this.params.bank === 'custom' && this._customBuffer) return this._customBuffer;
      const builtIn = this.engine.builtInSamples;
      return (builtIn && builtIn[this.params.bank]) || (builtIn && builtIn.break) || null;
    }

    _getReversedBuffer(srcBuf) {
      if (!srcBuf) return null;
      if (this._reversedCache.has(srcBuf)) return this._reversedCache.get(srcBuf);
      const rev = this.ctx.createBuffer(srcBuf.numberOfChannels, srcBuf.length, srcBuf.sampleRate);
      for (let ch = 0; ch < srcBuf.numberOfChannels; ch++) {
        const s = srcBuf.getChannelData(ch);
        const d = rev.getChannelData(ch);
        for (let i = 0, n = s.length; i < n; i++) {
          d[i] = s[n - 1 - i];
        }
      }
      this._reversedCache.set(srcBuf, rev);
      return rev;
    }

    async loadAudioFile(file) {
      const arr = await file.arrayBuffer();
      const decoded = await this.ctx.decodeAudioData(arr);
      this._customBuffer = decoded;
      this._customName = file.name.slice(0, 18);
      this.setParam('bank', 'custom');
      return this._customName;
    }

    triggerSlice(time) {
      if (this._destroyed || !this.ctx || this.ctx.state !== 'running') return;
      const baseBuf = this.getActiveBuffer();
      if (!baseBuf) return;

      const buf = this.params.reverse ? this._getReversedBuffer(baseBuf) : baseBuf;
      const t = Math.max(this.ctx.currentTime, time || this.ctx.currentTime);

      let cvVolts = 0;
      if (this.engine.getPortConnections(this.getPortId('pitch_in')).length > 0) {
        this.pitchAnalyser.getFloatTimeDomainData(this._pitchBuf);
        cvVolts = DSP.clamp(this._pitchBuf[0], -2, 3);
      }

      const rate = DSP.clamp(Math.pow(2, (this.params.pitch / 12) + cvVolts), 0.25, 4.0);
      const startSec = DSP.clamp(this.params.start, 0, 0.92) * buf.duration;
      const durSec = Math.min(DSP.clamp(this.params.decay, 0.05, 2.0), Math.max(0.03, (buf.duration - startSec) / rate));

      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.setValueAtTime(rate, t);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(1.0, t + 0.004);
      env.gain.setValueAtTime(1.0, Math.max(t + 0.005, t + durSec - 0.025));
      env.gain.linearRampToValueAtTime(0.0001, t + durSec);

      src.connect(env);
      env.connect(this.audioOut);
      src.start(t, startSec, durSec + 0.02);
      this._activeSources.add(src);
      src.onended = () => {
        this._activeSources.delete(src);
        try { src.disconnect(); env.disconnect(); } catch (_e) {}
      };

      const delayMs = Math.max(0, (t - this.ctx.currentTime) * 1000);
      setTimeout(() => { this._trigFlashUntil = performance.now() + 100; }, delayMs);
    }

    getVisualState() {
      return {
        trigFlash: performance.now() < this._trigFlashUntil,
        customName: this._customName
      };
    }

    destroy() {
      for (const s of this._activeSources) {
        try { s.stop(); s.disconnect(); } catch (_e) {}
      }
      this._activeSources.clear();
      try {
        this.pitchCvIn.disconnect();
        this.pitchAnalyser.disconnect();
        this.audioOut.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // 23. EXTERNAL MICROPHONE / INSTRUMENT INPUT + ENVELOPE FOLLOWER
  // ---------------------------------------------------------------------------
  class ExtMicModule extends SynthModule {
    constructor(engine, id, title = 'EXT MIC / IN') {
      super(engine, id, 'ext_in', title);

      this.params = {
        gain: 0.75,      // 0..2.0 input preamp gain
        envSens: 1.0,    // 0.2..3.0 envelope follower sensitivity
        muted: false
      };

      this._stream = null;
      this._micSource = null;
      this._enabled = false;
      this._status = 'Inaktiv';

      this.preamp = this.ctx.createGain();
      this.preamp.gain.value = this.params.gain;

      this.meterAnalyser = this.ctx.createAnalyser();
      this.meterAnalyser.fftSize = 256;
      this._meterBuf = new Float32Array(256);
      this.preamp.connect(this.meterAnalyser);

      // Envelope Follower CV output (0..+1V extracted from live audio amplitude!)
      this.envSource = this.ctx.createConstantSource();
      this.envSource.offset.value = 0.0;
      this.envOut = this.ctx.createGain();
      this.envSource.connect(this.envOut);
      this.envSource.start();

      this._currentLevel = 0;
      this._envTimer = setInterval(() => {
        if (this._destroyed || !this._enabled || !this.engine.isPowered) {
          this._currentLevel = 0;
          return;
        }
        this.meterAnalyser.getFloatTimeDomainData(this._meterBuf);
        let sumSq = 0;
        for (let i = 0; i < this._meterBuf.length; i++) {
          sumSq += this._meterBuf[i] * this._meterBuf[i];
        }
        const rms = Math.sqrt(sumSq / this._meterBuf.length);
        const target = DSP.clamp(rms * 3.8 * this.params.envSens, 0, 1);
        this._currentLevel = target;
        this._smoothSet(this.envSource.offset, target, 0.025);
      }, 25);

      this.registerPort({ key: 'audio_out', label: 'AUDIO OUT', direction: 'out', signalType: 'audio', node: this.preamp });
      this.registerPort({ key: 'env_out',   label: 'ENV CV',    direction: 'out', signalType: 'audio', node: this.envOut });
    }

    async toggleMic() {
      if (this._enabled) {
        this._stopMic();
        return false;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this._status = 'Kein Mic-Support';
        return false;
      }
      try {
        this._stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
        this._micSource = this.ctx.createMediaStreamSource(this._stream);
        this._micSource.connect(this.preamp);
        this._enabled = true;
        this._status = 'LIVE AKTIV';
        return true;
      } catch (_err) {
        this._status = 'Zugriff verweigert';
        return false;
      }
    }

    _stopMic() {
      this._enabled = false;
      this._status = 'Inaktiv';
      if (this._micSource) {
        try { this._micSource.disconnect(); } catch (_e) {}
        this._micSource = null;
      }
      if (this._stream) {
        this._stream.getTracks().forEach((tr) => tr.stop());
        this._stream = null;
      }
      this._smoothSet(this.envSource.offset, 0, 0.02);
    }

    _applyParam() {
      const g = this.params.muted ? 0 : DSP.clamp(this.params.gain, 0, 2.0);
      this._smoothSet(this.preamp.gain, g, 0.015);
    }

    getVisualState() {
      return {
        enabled: this._enabled,
        level: this._currentLevel,
        status: this._status
      };
    }

    destroy() {
      clearInterval(this._envTimer);
      this._stopMic();
      try {
        this.envSource.stop();
        this.envSource.disconnect();
        this.envOut.disconnect();
        this.preamp.disconnect();
        this.meterAnalyser.disconnect();
      } catch (_e) {}
      super.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // Register All 7 Pro Modules in Central Catalog (Total = 24 Modules!)
  // ---------------------------------------------------------------------------
  Object.assign(MODULE_CATALOG, {
    resonator: {
      type: 'resonator',
      shortName: 'RESONATOR',
      defaultTitle: 'RESONATOR PLUCK',
      hp: 15,
      cls: ResonatorPluckModule,
      description: 'Physical Modeling Resonator (String / Bell / Marimba à la Rings)'
    },
    chord_vco: {
      type: 'chord_vco',
      shortName: 'SUPER/CHORD',
      defaultTitle: 'SUPER & CHORD',
      hp: 15,
      cls: SuperChordModule,
      description: '5-Voice SuperSaw, Poly-Chord & Vocal Formant Morphing VCO'
    },
    maths: {
      type: 'maths',
      shortName: 'MATHS',
      defaultTitle: 'DUAL MATHS',
      hp: 16,
      cls: MathsModule,
      description: 'Dual Cycling Function Generator mit EOC-Trigger & CV-Sum'
    },
    chorus: {
      type: 'chorus',
      shortName: 'CHORUS/PHAS',
      defaultTitle: 'CHORUS & PHASER',
      hp: 14,
      cls: ChorusPhaserModule,
      description: 'Juno-60 Stereo BBD Chorus & 6-Stage Allpass Analog Phaser'
    },
    logic_pan: {
      type: 'logic_pan',
      shortName: 'LOGIC / PAN',
      defaultTitle: 'LOGIC & PAN',
      hp: 14,
      cls: LogicPanModule,
      description: 'Boolean Gate Logic (AND/OR/XOR) & VC Stereo Auto-Panner'
    },
    sampler: {
      type: 'sampler',
      shortName: 'SAMPLER',
      defaultTitle: 'SAMPLE SLICER',
      hp: 15,
      cls: SamplerModule,
      description: 'Drag-and-Drop Audio Sampler & Breakbeat Slicer mit Pitch CV & Reverse'
    },
    ext_in: {
      type: 'ext_in',
      shortName: 'EXT MIC IN',
      defaultTitle: 'EXT MIC / IN',
      hp: 12,
      cls: ExtMicModule,
      description: 'Live Mikrofon/Instrument Preamp mit Echtzeit Envelope Follower CV'
    }
  });

  Eurorack.ResonatorPluckModule = ResonatorPluckModule;
  Eurorack.SuperChordModule = SuperChordModule;
  Eurorack.MathsModule = MathsModule;
  Eurorack.ChorusPhaserModule = ChorusPhaserModule;
  Eurorack.LogicPanModule = LogicPanModule;
  Eurorack.SamplerModule = SamplerModule;
  Eurorack.ExtMicModule = ExtMicModule;
})(window);
