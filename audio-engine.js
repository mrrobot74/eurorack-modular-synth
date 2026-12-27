'use strict';

/**
 * audio-engine.js
 * Central Web Audio API DSP Manager, Master Limiter, Port Routing & Gate/Trigger Event Bus.
 * Strictly decoupled from UI and SVG patch cable logic.
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});

  // ---------------------------------------------------------------------------
  // DSP Math & Utility Helpers
  // ---------------------------------------------------------------------------
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  const DSP = {
    /** Convert MIDI note number (0..127) to frequency in Hz (A4 = 440Hz). */
    midiToFreq(midi) {
      return 440 * Math.pow(2, (midi - 69) / 12);
    },

    /** Convert MIDI note to 1V/Oct CV where C3 (MIDI 48) = 0.0 V. */
    midiToVolts(midi) {
      return (midi - 48) / 12;
    },

    /** Format MIDI note as human-readable pitch label (e.g., C2, F#3). */
    midiToNoteName(midi) {
      const m = Math.round(midi);
      const octave = Math.floor(m / 12) - 1;
      const name = NOTE_NAMES[((m % 12) + 12) % 12];
      return `${name}${octave}`;
    },

    /** Clamp a numeric value to [min, max]. */
    clamp(value, min, max) {
      return Math.min(max, Math.max(min, value));
    },

    /** Linear interpolation. */
    lerp(a, b, t) {
      return a + (b - a) * t;
    },

    /** Exponential mapping from normalized [0..1] to [min..max] (min > 0). */
    expMap(norm, min, max) {
      return min * Math.pow(max / min, DSP.clamp(norm, 0, 1));
    },

    /** Inverse exponential mapping from [min..max] to [0..1]. */
    invExpMap(val, min, max) {
      return Math.log(DSP.clamp(val, min, max) / min) / Math.log(max / min);
    },

    /**
     * Safely anchor an AudioParam at a scheduled future/present time before starting a new ramp.
     * Uses native cancelAndHoldAtTime when available, with a safe fallback.
     */
    anchorParam(param, time) {
      if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(time);
      } else {
        param.cancelScheduledValues(time);
        param.setValueAtTime(param.value, time);
      }
    },

    /** Generate gentle analog-style soft-clipper curve for master bus safety. */
    createSoftClipCurve(samples = 4096) {
      const curve = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        // Transparent inside [-0.85, 0.85], gently rounds transients above 0.85
        if (Math.abs(x) <= 0.85) {
          curve[i] = x;
        } else {
          const sign = x < 0 ? -1 : 1;
          const excess = Math.abs(x) - 0.85;
          curve[i] = sign * (0.85 + 0.145 * Math.tanh(excess / 0.145));
        }
      }
      return curve;
    },

    /** Generate smooth comparator waveshaper curve for analog-style Pulse Width Modulation. */
    createPwmComparatorCurve(samples = 4096) {
      const curve = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        // Steep tanh creates crisp pulse edges with drastically reduced aliasing vs step function
        curve[i] = Math.tanh(x * 48);
      }
      return curve;
    },

    /**
     * Precision cached WaveShaper curves for the Distortion & Wavefolder module.
     * Input drive is pre-scaled into [-1, +1] so curves remain fold-active across the full range.
     */
    _shaperCurveCache: {},

    getShaperCurve(mode) {
      if (this._shaperCurveCache[mode]) {
        return this._shaperCurveCache[mode];
      }
      const samples = 8192;
      const curve = new Float32Array(samples);

      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;

        if (mode === 'fold') {
          // West-Coast Buchla-style multi-stage trigonometric wavefolder (~3.5 folds across [-1, 1])
          const u = x * 5.6;
          curve[i] = Math.sin(u) * 0.86;
        } else if (mode === 'tube') {
          // Warm asymmetric analog triode / tape overdrive (rich even + odd harmonics)
          const u = x * 8.5;
          curve[i] = u >= 0
            ? Math.tanh(u * 1.18) * 0.88
            : Math.tanh(u * 0.86) * 0.92;
        } else if (mode === 'fuzz') {
          // Aggressive silicon diode hard-clipping fuzz with slight cubic bite
          const u = x * 17.5;
          const clipped = Math.max(-1, Math.min(1, u * 0.85));
          curve[i] = (clipped - 0.16 * Math.pow(clipped, 3)) * 0.86;
        } else if (mode === 'dual') {
          // Series Wavefolder -> Analog Tube Overdrive (dirty West-Coast industrial texture)
          const u = x * 5.8;
          const folded = Math.sin(u) + 0.34 * Math.sin(u * 2.0);
          curve[i] = Math.tanh(folded * 2.2) * 0.86;
        } else {
          curve[i] = x;
        }
      }

      this._shaperCurveCache[mode] = curve;
      return curve;
    },

    /**
     * Procedurally generate a rich, decorrelated stereo algorithmic reverb impulse response.
     * Includes early reflection taps and progressive high-frequency damping.
     */
    createReverbImpulse(ctx, duration = 2.6, decay = 2.8) {
      const sampleRate = ctx.sampleRate;
      const length = Math.floor(sampleRate * duration);
      const impulse = ctx.createBuffer(2, length, sampleRate);

      for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch);
        let lpState = 0;
        let lpState2 = 0;

        // Deterministic-ish lush noise tail with progressive lowpass darkening
        for (let i = 0; i < length; i++) {
          const t = i / length;
          const env = Math.pow(1 - t, decay);
          const white = Math.random() * 2 - 1;

          // Progressive damping: bright attack, darker warm tail
          const alpha = 0.08 + 0.55 * Math.pow(1 - t, 1.8);
          lpState += alpha * (white - lpState);
          lpState2 += (alpha * 0.85) * (lpState - lpState2);

          // Gentle fade-in over first 6ms to avoid click
          const attackFade = i < sampleRate * 0.006 ? i / (sampleRate * 0.006) : 1;
          data[i] = lpState2 * env * attackFade * 0.62;
        }

        // Add subtle stereo early reflections for spatial realism
        const taps = ch === 0
          ? [[0.011, 0.42], [0.019, -0.32], [0.031, 0.28], [0.047, -0.22], [0.068, 0.16]]
          : [[0.013, -0.40], [0.023, 0.34], [0.037, -0.26], [0.053, 0.21], [0.074, -0.15]];

        for (const [sec, amp] of taps) {
          const idx = Math.floor(sec * sampleRate);
          if (idx < length) {
            data[idx] += amp * 0.55;
          }
        }
      }

      return impulse;
    },

    /** Musical scale intervals for Turing Machine / Sequencer Quantizer. */
    SCALES: {
      minor:  [0, 2, 3, 5, 7, 8, 10],
      penta:  [0, 3, 5, 7, 10],
      phryg:  [0, 1, 3, 5, 7, 8, 10],
      dorian: [0, 2, 3, 5, 7, 9, 10],
      major:  [0, 2, 4, 5, 7, 9, 11],
      chrom:  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    },

    /** Quantize a continuous or integer MIDI pitch into the nearest note of a musical scale. */
    quantizeMidi(midi, scaleKey = 'minor', rootSemitone = 0) {
      const scale = DSP.SCALES[scaleKey] || DSP.SCALES.minor;
      const shifted = midi - rootSemitone;
      const octave = Math.floor(shifted / 12);
      const deg = ((shifted % 12) + 12) % 12;
      let best = scale[0];
      let bestDiff = 99;
      for (const note of scale) {
        const diff = Math.abs(note - deg);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = note;
        }
      }
      // Also check wrap to next octave root (12)
      if (Math.abs(12 - deg) < bestDiff) {
        return DSP.clamp((octave + 1) * 12 + rootSemitone, 24, 84);
      }
      return DSP.clamp(octave * 12 + best + rootSemitone, 24, 84);
    },

    /** Bjorklund algorithm for authentic Euclidean rhythms (returns boolean[steps]). */
    bjorklund(steps, hits, rotate = 0) {
      const n = Math.max(1, Math.min(16, Math.round(steps)));
      const k = Math.max(0, Math.min(n, Math.round(hits)));
      if (k === 0) return new Array(n).fill(false);
      if (k === n) return new Array(n).fill(true);

      let groups = [];
      for (let i = 0; i < n; i++) {
        groups.push([i < k]);
      }

      let left = k;
      let right = n - k;
      while (right > 1) {
        const minCount = Math.min(left, right);
        for (let i = 0; i < minCount; i++) {
          groups[i] = groups[i].concat(groups.pop());
        }
        left = minCount;
        right = groups.length - minCount;
        if (left === 0 || right === 0) break;
      }

      const flat = groups.flat();
      const rot = ((Math.round(rotate) % n) + n) % n;
      if (rot === 0) return flat;
      return flat.map((_, idx) => flat[(idx - rot + n) % n]);
    },

    /** Generate seamless White Noise buffer (3 seconds). */
    createWhiteNoiseBuffer(ctx, duration = 3.0) {
      const length = Math.floor(ctx.sampleRate * duration);
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * 0.72;
      }
      return buf;
    },

    /** Generate warm Paul Kellet Pink Noise buffer (-3 dB/oct, 3 seconds). */
    createPinkNoiseBuffer(ctx, duration = 3.0) {
      const length = Math.floor(ctx.sampleRate * duration);
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
        data[i] = DSP.clamp(pink, -0.95, 0.95);
      }
      return buf;
    },

    /** Encode captured Float32 stereo chunks into a standard 16-bit PCM RIFF WAV Blob. */
    encodeWavStereo(leftChunks, rightChunks, sampleRate) {
      let totalSamples = 0;
      for (const ch of leftChunks) totalSamples += ch.length;

      const dataByteLen = totalSamples * 4; // 2 channels * 2 bytes per sample
      const buffer = new ArrayBuffer(44 + dataByteLen);
      const view = new DataView(buffer);

      const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      };

      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataByteLen, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);           // PCM chunk size
      view.setUint16(20, 1, true);            // PCM format
      view.setUint16(22, 2, true);            // 2 channels (stereo)
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 4, true);
      view.setUint16(32, 4, true);            // block align
      view.setUint16(34, 16, true);           // 16 bits per sample
      writeStr(36, 'data');
      view.setUint32(40, dataByteLen, true);

      let offset = 44;
      for (let c = 0; c < leftChunks.length; c++) {
        const L = leftChunks[c];
        const R = rightChunks[c];
        for (let i = 0; i < L.length; i++) {
          const sl = Math.max(-1, Math.min(1, L[i]));
          const sr = Math.max(-1, Math.min(1, R[i]));
          view.setInt16(offset, sl < 0 ? sl * 0x8000 : sl * 0x7fff, true);
          view.setInt16(offset + 2, sr < 0 ? sr * 0x8000 : sr * 0x7fff, true);
          offset += 4;
        }
      }

      return new Blob([buffer], { type: 'audio/wav' });
    },

    /** Musical 4-voice chord intervals (semitones) for SUPER / CHORD module. */
    CHORDS: [
      { name: 'OCT',  semi: [0, 12, 0, -12] },
      { name: '5TH',  semi: [0, 7, 12, 19] },
      { name: 'MIN',  semi: [0, 3, 7, 12] },
      { name: 'MAJ',  semi: [0, 4, 7, 12] },
      { name: 'MIN7', semi: [0, 3, 7, 10] },
      { name: 'MAJ7', semi: [0, 4, 7, 11] },
      { name: 'SUS4', semi: [0, 5, 7, 12] }
    ],

    /** Vocal vowel formant center frequencies [F1, F2] Hz for Formant Morphing. */
    FORMANTS: [
      { name: 'A', f1: 730, f2: 1090 },
      { name: 'E', f1: 530, f2: 1840 },
      { name: 'I', f1: 270, f2: 2290 },
      { name: 'O', f1: 570, f2: 840 },
      { name: 'U', f1: 300, f2: 870 }
    ],

    /** Synthesize 3 built-in studio sample buffers for the Sample Slicer module. */
    createBuiltInSamples(ctx) {
      const sr = ctx.sampleRate;

      // 1. BREAK: 1.6s procedural punchy 4-hit Breakbeat (Kick - Hat - Snare - Hat)
      const breakLen = Math.floor(sr * 1.6);
      const breakBuf = ctx.createBuffer(1, breakLen, sr);
      const bd = breakBuf.getChannelData(0);
      for (let i = 0; i < breakLen; i++) {
        const t = i / sr;
        let s = 0;
        // Kick at 0.0s & 1.0s
        for (const kt of [0.0, 1.0]) {
          const dt = t - kt;
          if (dt >= 0 && dt < 0.35) {
            const f = 54 + 185 * Math.exp(-dt * 38);
            s += Math.sin(2 * Math.PI * f * dt) * Math.exp(-dt * 10) * 0.85;
          }
        }
        // Snare at 0.4s & 1.2s
        for (const st of [0.4, 1.2]) {
          const dt = t - st;
          if (dt >= 0 && dt < 0.24) {
            s += ((Math.random() * 2 - 1) * 0.55 + Math.sin(2 * Math.PI * 195 * dt) * 0.45) * Math.exp(-dt * 18);
          }
        }
        // Crisp 8th Hats at 0.2, 0.6, 0.8, 1.4
        for (const ht of [0.2, 0.6, 0.8, 1.4]) {
          const dt = t - ht;
          if (dt >= 0 && dt < 0.09) {
            const prev = i > 0 ? bd[i - 1] : 0;
            const white = Math.random() * 2 - 1;
            s += (white - prev * 0.7) * Math.exp(-dt * 42) * 0.36;
          }
        }
        bd[i] = Math.tanh(s * 1.15);
      }

      // 2. CHORD: 1.4s warm Dub Techno Minor-9th Chord Stab
      const chordLen = Math.floor(sr * 1.4);
      const chordBuf = ctx.createBuffer(1, chordLen, sr);
      const cd = chordBuf.getChannelData(0);
      const chordFreqs = [130.81, 155.56, 196.0, 233.08, 293.66]; // Cm9
      let lp = 0;
      for (let i = 0; i < chordLen; i++) {
        const t = i / sr;
        const env = (t < 0.008 ? t / 0.008 : 1) * Math.exp(-t * 2.4);
        let sum = 0;
        for (let k = 0; k < chordFreqs.length; k++) {
          const f = chordFreqs[k] * (1 + (k % 2 === 0 ? 0.003 : -0.003));
          const saw = 2 * ((t * f) % 1) - 1;
          sum += saw * 0.24;
        }
        const alpha = 0.05 + 0.35 * Math.exp(-t * 5.0);
        lp += alpha * (sum - lp);
        cd[i] = Math.tanh(lp * env * 1.6);
      }

      // 3. VOCAL: 1.2s sci-fi resonant vocal formant choir swell
      const vocLen = Math.floor(sr * 1.2);
      const vocBuf = ctx.createBuffer(1, vocLen, sr);
      const vd = vocBuf.getChannelData(0);
      for (let i = 0; i < vocLen; i++) {
        const t = i / sr;
        const env = (t < 0.03 ? t / 0.03 : 1) * Math.exp(-t * 2.1);
        const vib = 1 + 0.012 * Math.sin(2 * Math.PI * 5.2 * t);
        const f0 = 220 * vib;
        const p = Math.sin(2 * Math.PI * f0 * t) * 0.45
          + Math.sin(2 * Math.PI * f0 * 3 * t) * 0.32 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 1.5 * t))
          + Math.sin(2 * Math.PI * f0 * 5 * t) * 0.22 * (0.5 + 0.5 * Math.cos(2 * Math.PI * 2.1 * t))
          + Math.sin(2 * Math.PI * f0 * 7 * t) * 0.14;
        vd[i] = Math.tanh(p * env * 1.1);
      }

      return { break: breakBuf, chord: chordBuf, vocal: vocBuf };
    }
  };

  Eurorack.DSP = DSP;

  // ---------------------------------------------------------------------------
  // Gate / Trigger Event Bus
  // ---------------------------------------------------------------------------
  class GateEventBus {
    constructor(audioEngine) {
      this.audioEngine = audioEngine;
      /** @type {Map<string, Set<string>>} sourcePortId -> Set<targetPortId> */
      this.routes = new Map();
      /** @type {Map<string, { onGateOn: Function, onGateOff: Function }>} */
      this.targets = new Map();
      /** @type {Set<string>} currently high gate source ports */
      this.highSources = new Set();
      /** @type {Map<string, { start: number, end: number }>} activity tracking for Cable Glow */
      this._portActivity = new Map();
    }

    registerTarget(portId, handlers) {
      this.targets.set(portId, handlers);
    }

    unregisterTarget(portId) {
      this.targets.delete(portId);
      for (const targetSet of this.routes.values()) {
        targetSet.delete(portId);
      }
    }

    connect(sourcePortId, targetPortId) {
      if (!this.routes.has(sourcePortId)) {
        this.routes.set(sourcePortId, new Set());
      }
      const set = this.routes.get(sourcePortId);
      if (set.has(targetPortId)) return false;
      set.add(targetPortId);

      // If the source gate is already high when patched, immediately notify target
      if (this.highSources.has(sourcePortId) && this.audioEngine.ctx) {
        const handler = this.targets.get(targetPortId);
        if (handler && handler.onGateOn) {
          handler.onGateOn(this.audioEngine.ctx.currentTime);
        }
      }
      return true;
    }

    disconnect(sourcePortId, targetPortId) {
      const set = this.routes.get(sourcePortId);
      if (!set || !set.has(targetPortId)) return false;
      set.delete(targetPortId);
      if (set.size === 0) {
        this.routes.delete(sourcePortId);
      }

      // Prevent stuck notes if cable is pulled while gate is high
      if (this.audioEngine.ctx) {
        const handler = this.targets.get(targetPortId);
        if (handler && handler.onGateOff) {
          handler.onGateOff(this.audioEngine.ctx.currentTime);
        }
      }
      return true;
    }

    emitGateOn(sourcePortId, time) {
      this.highSources.add(sourcePortId);
      const t = time || (this.audioEngine.ctx ? this.audioEngine.ctx.currentTime : 0);
      this._portActivity.set(sourcePortId, { start: t, end: t + 10 });
      const targets = this.routes.get(sourcePortId);
      if (!targets) return;
      for (const targetPortId of targets) {
        const handler = this.targets.get(targetPortId);
        if (handler && handler.onGateOn) {
          handler.onGateOn(time);
        }
      }
    }

    emitGateOff(sourcePortId, time) {
      this.highSources.delete(sourcePortId);
      const t = time || (this.audioEngine.ctx ? this.audioEngine.ctx.currentTime : 0);
      const prev = this._portActivity.get(sourcePortId);
      if (prev) {
        prev.end = t;
      }
      const targets = this.routes.get(sourcePortId);
      if (!targets) return;
      for (const targetPortId of targets) {
        const handler = this.targets.get(targetPortId);
        if (handler && handler.onGateOff) {
          handler.onGateOff(time);
        }
      }
    }

    /** Schedule both Gate ON and Gate OFF at sample-accurate AudioContext timestamps. */
    triggerGate(sourcePortId, startTime, durationSec) {
      const safeDur = Math.max(0.008, durationSec);
      this._portActivity.set(sourcePortId, { start: startTime, end: startTime + Math.max(0.08, safeDur) });
      const targets = this.routes.get(sourcePortId);
      if (!targets) return;
      for (const targetPortId of targets) {
        const handler = this.targets.get(targetPortId);
        if (handler) {
          if (handler.onGateOn) handler.onGateOn(startTime);
          if (handler.onGateOff) handler.onGateOff(startTime + safeDur);
        }
      }
    }

    /** Return live 0..1 glow intensity for a Gate output port at current AudioContext time. */
    getPortActivity(sourcePortId) {
      const rec = this._portActivity.get(sourcePortId);
      if (!rec || !this.audioEngine.ctx) return 0;
      const now = this.audioEngine.ctx.currentTime;
      if (now < rec.start) return 0;
      if (now <= rec.end) return 1.0;
      const decay = 1 - (now - rec.end) / 0.14;
      return decay > 0 ? decay : 0;
    }

    releaseAllGates() {
      const now = this.audioEngine.ctx ? this.audioEngine.ctx.currentTime : 0;
      this.highSources.clear();
      for (const handler of this.targets.values()) {
        if (handler && handler.onGateOff) {
          handler.onGateOff(now);
        }
      }
    }

    clear() {
      this.releaseAllGates();
      this.routes.clear();
    }
  }

  // ---------------------------------------------------------------------------
  // Central AudioEngine Manager
  // ---------------------------------------------------------------------------
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.isPowered = false;
      this.isInitialized = false;

      // Master chain nodes
      this.masterBus = null;
      this.preLimiterAnalyser = null;
      this.softClipper = null;
      this.limiter = null;
      this.masterMute = null;
      this.sharedReverbImpulse = null;

      // Metering buffer
      this._meterBuffer = null;
      this._clipHoldUntil = 0;

      // Port and connection registries
      /** @type {Map<string, Object>} */
      this.ports = new Map();
      /** @type {Map<string, Object>} */
      this.connections = new Map();
      this._connCounter = 0;

      // Gate / Trigger Event Bus
      this.gateBus = new GateEventBus(this);

      // Event hooks for observers (e.g., UI / Cables)
      this._listeners = {
        powerChange: new Set(),
        connectionChange: new Set()
      };
    }

    on(event, fn) {
      if (this._listeners[event]) {
        this._listeners[event].add(fn);
      }
    }

    off(event, fn) {
      if (this._listeners[event]) {
        this._listeners[event].delete(fn);
      }
    }

    _emit(event, payload) {
      if (!this._listeners[event]) return;
      for (const fn of this._listeners[event]) {
        try {
          fn(payload);
        } catch (err) {
          console.error(`[AudioEngine] Listener error (${event}):`, err);
        }
      }
    }

    /** Create AudioContext and master protection chain (safe to call multiple times). */
    init() {
      if (this.isInitialized && this.ctx) return this.ctx;

      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API wird von diesem Browser nicht unterstützt.');
      }

      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      // Stereo master sum bus
      this.masterBus = this.ctx.createGain();
      this.masterBus.gain.value = 1.0;
      this.masterBus.channelCount = 2;
      this.masterBus.channelCountMode = 'explicit';

      // Pre-limiter analyser for clipping detection
      this.preLimiterAnalyser = this.ctx.createAnalyser();
      this.preLimiterAnalyser.fftSize = 512;
      this.preLimiterAnalyser.smoothingTimeConstant = 0.2;
      this._meterBuffer = new Float32Array(this.preLimiterAnalyser.fftSize);

      // Warm analog safety soft-clipper
      this.softClipper = this.ctx.createWaveShaper();
      this.softClipper.curve = DSP.createSoftClipCurve(4096);
      this.softClipper.oversample = '2x';

      // Transparent brickwall master limiter / compressor
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -2.0;
      this.limiter.knee.value = 4.0;
      this.limiter.ratio.value = 16.0;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.085;

      // Click-free power mute gate
      this.masterMute = this.ctx.createGain();
      this.masterMute.gain.value = 0.0;

      // Wire master chain
      this.masterBus.connect(this.preLimiterAnalyser);
      this.preLimiterAnalyser.connect(this.softClipper);
      this.softClipper.connect(this.limiter);
      this.limiter.connect(this.masterMute);
      this.masterMute.connect(this.ctx.destination);

      // Shared procedural buffers (reused across FX / Noise / Drum / Sampler modules)
      this.sharedReverbImpulse = DSP.createReverbImpulse(this.ctx, 2.7, 2.9);
      this.whiteNoiseBuffer = DSP.createWhiteNoiseBuffer(this.ctx, 3.0);
      this.pinkNoiseBuffer = DSP.createPinkNoiseBuffer(this.ctx, 3.0);
      this.builtInSamples = DSP.createBuiltInSamples(this.ctx);

      // Stereo WAV Recorder state
      this.isRecording = false;
      this._recLeft = [];
      this._recRight = [];
      this._recStartTime = 0;
      this._recNode = null;
      this._recSilentSink = null;

      this.isInitialized = true;
      return this.ctx;
    }

    /** Power on the synthesizer (resumes AudioContext and smoothly unmutes master). */
    async powerOn() {
      this.init();
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      const now = this.ctx.currentTime;
      DSP.anchorParam(this.masterMute.gain, now);
      this.masterMute.gain.linearRampToValueAtTime(1.0, now + 0.035);
      this.isPowered = true;
      this._emit('powerChange', true);
      return true;
    }

    /** Power off the synthesizer (smoothly fades out and suspends AudioContext). */
    async powerOff() {
      this.isPowered = false;
      this.gateBus.releaseAllGates();
      if (this.ctx && this.masterMute) {
        const now = this.ctx.currentTime;
        DSP.anchorParam(this.masterMute.gain, now);
        this.masterMute.gain.linearRampToValueAtTime(0.0, now + 0.035);
        await new Promise((resolve) => setTimeout(resolve, 45));
        if (!this.isPowered && this.ctx.state === 'running') {
          await this.ctx.suspend();
        }
      }
      this._emit('powerChange', false);
      return false;
    }

    /** Register a module jack (Audio/CV or Gate) in the central routing registry. */
    registerPort(port) {
      this.ports.set(port.id, port);
      if (port.signalType === 'gate' && port.direction === 'in' && port.gateHandlers) {
        this.gateBus.registerTarget(port.id, port.gateHandlers);
      }
    }

    /** Unregister a port and cleanly disconnect any attached cables. */
    unregisterPort(portId) {
      this.disconnectPort(portId);
      const port = this.ports.get(portId);
      if (port && port.signalType === 'gate' && port.direction === 'in') {
        this.gateBus.unregisterTarget(portId);
      }
      this.ports.delete(portId);
    }

    /** Check whether two ports can be patched together and return normalized { fromPort, toPort }. */
    validateConnection(portAId, portBId) {
      if (!portAId || !portBId || portAId === portBId) {
        return { valid: false, reason: 'Identische Buchse' };
      }
      const portA = this.ports.get(portAId);
      const portB = this.ports.get(portBId);
      if (!portA || !portB) {
        return { valid: false, reason: 'Buchse nicht gefunden' };
      }
      if (portA.direction === portB.direction) {
        return { valid: false, reason: 'Nur Ausgang mit Eingang verbindbar' };
      }
      if (portA.signalType !== portB.signalType) {
        return { valid: false, reason: 'Inkompatibler Signaltyp (Audio/CV vs. Gate)' };
      }

      const fromPort = portA.direction === 'out' ? portA : portB;
      const toPort = portA.direction === 'in' ? portA : portB;

      // Prevent duplicate exact cable between the same pair
      for (const conn of this.connections.values()) {
        if (conn.fromPortId === fromPort.id && conn.toPortId === toPort.id) {
          return { valid: false, reason: 'Verbindung existiert bereits' };
        }
      }

      return { valid: true, fromPort, toPort };
    }

    /** Create a clean Web Audio or GateEventBus patch connection. */
    connect(portAId, portBId, meta = {}) {
      const check = this.validateConnection(portAId, portBId);
      if (!check.valid) return null;

      const { fromPort, toPort } = check;

      if (fromPort.signalType === 'audio') {
        if (!fromPort.node || !toPort.node) {
          console.warn('[AudioEngine] Missing Web Audio node for connection:', fromPort.id, '->', toPort.id);
          return null;
        }
        try {
          fromPort.node.connect(toPort.node);
        } catch (err) {
          console.error('[AudioEngine] AudioNode.connect failed:', err);
          return null;
        }
      } else if (fromPort.signalType === 'gate') {
        this.gateBus.connect(fromPort.id, toPort.id);
      }

      const id = meta.id || `cable_${++this._connCounter}`;
      const connection = {
        id,
        fromPortId: fromPort.id,
        toPortId: toPort.id,
        signalType: fromPort.signalType,
        color: meta.color || null
      };

      this.connections.set(id, connection);
      this._emit('connectionChange', { action: 'connect', connection });
      return connection;
    }

    /** Cleanly disconnect a specific patch cable without breaking sibling fan-outs. */
    disconnect(connectionId) {
      const conn = this.connections.get(connectionId);
      if (!conn) return false;

      const fromPort = this.ports.get(conn.fromPortId);
      const toPort = this.ports.get(conn.toPortId);

      if (conn.signalType === 'audio') {
        if (fromPort && fromPort.node && toPort && toPort.node) {
          try {
            fromPort.node.disconnect(toPort.node);
          } catch (err) {
            // Node may already have been torn down during module removal
          }
        }
      } else if (conn.signalType === 'gate') {
        this.gateBus.disconnect(conn.fromPortId, conn.toPortId);
      }

      this.connections.delete(connectionId);
      this._emit('connectionChange', { action: 'disconnect', connection: conn });
      return true;
    }

    /** Disconnect all cables attached to a specific jack (e.g., right-click on jack). */
    disconnectPort(portId) {
      const toRemove = [];
      for (const conn of this.connections.values()) {
        if (conn.fromPortId === portId || conn.toPortId === portId) {
          toRemove.push(conn.id);
        }
      }
      for (const id of toRemove) {
        this.disconnect(id);
      }
      return toRemove.length;
    }

    /** Remove all active patch cables across the entire rack. */
    disconnectAll() {
      const ids = Array.from(this.connections.keys());
      for (const id of ids) {
        this.disconnect(id);
      }
      this.gateBus.clear();
    }

    /** Return list of all current connections for serialization. */
    getConnections() {
      return Array.from(this.connections.values());
    }

    /** Get all connections involving a specific port. */
    getPortConnections(portId) {
      const list = [];
      for (const conn of this.connections.values()) {
        if (conn.fromPortId === portId || conn.toPortId === portId) {
          list.push(conn);
        }
      }
      return list;
    }

    /** Compute live master bus peak and clipping LED state (with peak hold). */
    getMasterMeter() {
      if (!this.isPowered || !this.preLimiterAnalyser || !this._meterBuffer) {
        return { peak: 0, clipping: false, reduction: 0 };
      }
      this.preLimiterAnalyser.getFloatTimeDomainData(this._meterBuffer);
      let peak = 0;
      for (let i = 0; i < this._meterBuffer.length; i++) {
        const a = Math.abs(this._meterBuffer[i]);
        if (a > peak) peak = a;
      }
      const reduction = this.limiter ? Math.abs(this.limiter.reduction || 0) : 0;
      const now = performance.now();
      if (peak >= 0.94 || reduction >= 2.5) {
        this._clipHoldUntil = now + 260;
      }
      return {
        peak,
        clipping: now < this._clipHoldUntil,
        reduction
      };
    }

    /** Start lossless 16-bit Stereo WAV recording from post-limiter master output. */
    startRecording() {
      this.init();
      if (this.isRecording) return false;
      this._recLeft = [];
      this._recRight = [];
      this._recStartTime = performance.now();

      // ScriptProcessorNode works cleanly across both HTTP and file:// without AudioWorklet CORS issues
      if (typeof this.ctx.createScriptProcessor === 'function') {
        this._recNode = this.ctx.createScriptProcessor(4096, 2, 2);
        this._recSilentSink = this.ctx.createGain();
        this._recSilentSink.gain.value = 0.0;

        this._recNode.onaudioprocess = (ev) => {
          if (!this.isRecording) return;
          const inL = ev.inputBuffer.getChannelData(0);
          const inR = ev.inputBuffer.numberOfChannels > 1
            ? ev.inputBuffer.getChannelData(1)
            : inL;
          this._recLeft.push(new Float32Array(inL));
          this._recRight.push(new Float32Array(inR));
        };

        this.limiter.connect(this._recNode);
        this._recNode.connect(this._recSilentSink);
        this._recSilentSink.connect(this.ctx.destination);
      }

      this.isRecording = true;
      return true;
    }

    /** Stop recording and return encoded stereo WAV Blob + duration. */
    stopRecording() {
      if (!this.isRecording) return null;
      this.isRecording = false;
      const durationSec = (performance.now() - this._recStartTime) / 1000;

      if (this._recNode) {
        try {
          this.limiter.disconnect(this._recNode);
          this._recNode.disconnect();
          this._recSilentSink.disconnect();
        } catch (_e) {}
        this._recNode.onaudioprocess = null;
        this._recNode = null;
        this._recSilentSink = null;
      }

      const blob = DSP.encodeWavStereo(this._recLeft, this._recRight, this.ctx.sampleRate);
      this._recLeft = [];
      this._recRight = [];
      return { blob, durationSec };
    }

    getRecordingDurationSec() {
      if (!this.isRecording) return 0;
      return (performance.now() - this._recStartTime) / 1000;
    }

    /**
     * Rebind all audio ports after AudioContext initialization (when modules are instantiated
     * before the first user gesture, or created directly once AudioContext exists).
     */
    get currentTime() {
      return this.ctx ? this.ctx.currentTime : 0;
    }
  }

  Eurorack.GateEventBus = GateEventBus;
  Eurorack.AudioEngine = AudioEngine;
})(window);
