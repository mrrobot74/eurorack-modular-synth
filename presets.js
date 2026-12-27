'use strict';

/**
 * presets.js
 * Built-in Eurorack factory presets (with 16-Step Rest/Tie/Glide patterns),
 * symmetrical 6U / 88HP rack layout, and JSON patch serialization/validation.
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});

  /**
   * Default 6U / 98HP symmetrical 2-row rack layout (12 modules):
   * Row 0 (98 HP): SEQ-16 (35) + VCO-1 (15) + VCO-2 (15) + MIX-4/RING (16) + DUAL LFO (17)
   * Row 1 (98 HP): ADSR-1 (13) + ADSR-2 (13) + VCF (14) + DRIVE & FOLDER (14) + DUAL VCA (13) + STEREO FX (14) + SCOPE/MASTER (17)
   */
  const DEFAULT_RACK_LAYOUT = [
    // Row 0
    { id: 'seq-1',    type: 'seq16',  title: '16-STEP SEQ',    row: 0 },
    { id: 'vco-1',    type: 'vco',    title: 'VCO-1',          row: 0 },
    { id: 'vco-2',    type: 'vco',    title: 'VCO-2',          row: 0 },
    { id: 'mixer-1',  type: 'mixer',  title: 'MIX-4 / RING',   row: 0 },
    { id: 'lfo-1',    type: 'lfo',    title: 'DUAL LFO',       row: 0 },
    // Row 1
    { id: 'adsr-1',   type: 'adsr',   title: 'ADSR-1 (AMP)',   row: 1 },
    { id: 'adsr-2',   type: 'adsr',   title: 'ADSR-2 (MOD)',   row: 1 },
    { id: 'vcf-1',    type: 'vcf',    title: 'MULTIMODE VCF',  row: 1 },
    { id: 'folder-1', type: 'folder', title: 'DRIVE & FOLDER', row: 1 },
    { id: 'vca-1',    type: 'vca',    title: 'DUAL VCA',       row: 1 },
    { id: 'fx-1',     type: 'fx',     title: 'STEREO FX',      row: 1 },
    { id: 'master-1', type: 'master', title: 'SCOPE & MASTER', row: 1 }
  ];

  function buildSeq16Params({
    bpm = 134,
    gateLength = 0.52,
    glideTime = 0.085,
    length = 16,
    division = '1/16',
    notes = [36, 36, 48, 39, 36, 36, 43, 46, 36, 36, 41, 43, 51, 48, 46, 43],
    rests = [],
    ties = [],
    glides = [],
    accents = []
  } = {}) {
    const restSet = new Set(rests);
    const tieSet = new Set(ties);
    const glideSet = new Set(glides);
    const accentSet = new Set(accents);
    const p = {
      bpm,
      gateLength,
      glideTime,
      length,
      division,
      playing: false
    };
    for (let i = 0; i < 16; i++) {
      p[`step${i}`] = notes[i] ?? 36;
      p[`rest${i}`] = restSet.has(i);
      p[`tie${i}`] = !restSet.has(i) && tieSet.has(i);
      p[`glide${i}`] = !restSet.has(i) && glideSet.has(i);
      p[`accent${i}`] = !restSet.has(i) && accentSet.has(i);
    }
    return p;
  }

  function cloneLayout(overrides = {}) {
    return DEFAULT_RACK_LAYOUT.map((m) => ({
      id: m.id,
      type: m.type,
      title: m.title,
      row: m.row,
      params: overrides[m.id] ? { ...overrides[m.id] } : {}
    }));
  }

  // ---------------------------------------------------------------------------
  // Built-in Factory Presets
  // ---------------------------------------------------------------------------
  const PRESETS = {
    acid_bassline: {
      id: 'acid_bassline',
      name: 'Acid Bassline (16-Step 303)',
      description: '16-Step 303-Acid-Bassline mit Rests, gebundenen Ties, Oktav-Glides und resonantem Filter.',
      autoPlay: true,
      modules: cloneLayout({
        'seq-1': buildSeq16Params({
          bpm: 134,
          gateLength: 0.5,
          glideTime: 0.085,
          length: 16,
          division: '1/16',
          // Classic C-minor 16-step TB-303 pattern with Rests, Ties, Glides & Accents
          notes:   [36, 36, 48, 39, 36, 36, 43, 46, 36, 36, 41, 43, 51, 48, 46, 43],
          rests:   [4, 9],
          ties:    [1, 2, 7, 11, 14],
          glides:  [2, 6, 7, 11, 13],
          accents: [0, 2, 7, 12]
        }),
        'vco-1': {
          waveform: 'sawtooth',
          coarse: 0,
          fine: 0,
          fmAmount: 0.0,
          modMode: 'fm'
        },
        'vco-2': {
          waveform: 'square',
          coarse: -12,
          fine: 6,
          fmAmount: 0.45,
          modMode: 'pwm'
        },
        'mixer-1': {
          ch1: 0.82,
          ch2: 0.46,
          ch3: 0.0,
          ch4: 0.0
        },
        'lfo-1': {
          rateA: 0.16,
          depthA: 0.28,
          waveA: 'sine',
          rateB: 0.42,
          depthB: 0.65,
          waveB: 'triangle'
        },
        'adsr-1': {
          attack: 0.004,
          decay: 0.19,
          sustain: 0.42,
          release: 0.14
        },
        'adsr-2': {
          attack: 0.003,
          decay: 0.17,
          sustain: 0.16,
          release: 0.12
        },
        'vcf-1': {
          mode: 'lowpass',
          cutoff: 235,
          resonance: 12.2,
          cvAmount: 0.84
        },
        'folder-1': {
          mode: 'tube',
          drive: 0.34,
          symmetry: 0.14,
          tone: 7200,
          cvAmount: 0.35,
          dryWet: 0.58
        },
        'vca-1': {
          gainA: 0.0,
          gainB: 0.0
        },
        'fx-1': {
          delayTime: 0.336,
          feedback: 0.38,
          reverb: 0.28,
          dryWet: 0.28
        },
        'master-1': {
          volume: 0.82
        }
      }),
      cables: [
        { from: 'seq-1:pitch_out',   to: 'vco-1:pitch_in',    color: '#29b6f6' },
        { from: 'seq-1:pitch_out',   to: 'vco-2:pitch_in',    color: '#26c6da' },
        { from: 'seq-1:gate_out',    to: 'adsr-1:gate_in',    color: '#ffca28' },
        { from: 'seq-1:gate_out',    to: 'adsr-2:gate_in',    color: '#ffd54f' },
        { from: 'vco-1:audio_out',   to: 'mixer-1:in1',       color: '#ef5350' },
        { from: 'vco-2:audio_out',   to: 'mixer-1:in2',       color: '#ff7043' },
        { from: 'lfo-1:out_b',       to: 'vco-2:fm_in',       color: '#9ccc65' },
        { from: 'mixer-1:mix_out',   to: 'vcf-1:audio_in',    color: '#ec407a' },
        { from: 'adsr-2:env_out',    to: 'vcf-1:cutoff_cv',   color: '#ab47bc' },
        { from: 'lfo-1:out_a',       to: 'vcf-1:cutoff_cv',   color: '#66bb6a' },
        { from: 'vcf-1:audio_out',   to: 'folder-1:audio_in', color: '#ff7043' },
        { from: 'seq-1:accent_out',  to: 'folder-1:fold_cv',  color: '#ff9800' },
        { from: 'folder-1:audio_out',to: 'vca-1:in_a',        color: '#ef5350' },
        { from: 'adsr-1:env_out',    to: 'vca-1:cv_a',        color: '#5c6bc0' },
        { from: 'vca-1:out_a',       to: 'fx-1:audio_in',     color: '#29b6f6' },
        { from: 'fx-1:audio_out',    to: 'master-1:main_in',  color: '#66bb6a' }
      ]
    },

    westcoast_fold: {
      id: 'westcoast_fold',
      name: 'West-Coast Wavefold',
      description: 'Buchla-inspirierter Sine/Tri-Wavefolder mit dynamischer ADSR- & LFO-Modulation über FOLD CV.',
      autoPlay: true,
      modules: cloneLayout({
        'seq-1': buildSeq16Params({
          bpm: 122,
          gateLength: 0.56,
          glideTime: 0.09,
          length: 16,
          division: '1/16',
          notes:  [40, 47, 52, 43, 40, 55, 52, 47, 38, 45, 50, 57, 55, 52, 47, 45],
          rests:  [4, 13],
          ties:   [2, 6, 11],
          glides: [2, 5, 11, 14]
        }),
        'vco-1': {
          waveform: 'sine',
          coarse: 0,
          fine: 0,
          fmAmount: 0.14,
          modMode: 'fm'
        },
        'vco-2': {
          waveform: 'triangle',
          coarse: 12,
          fine: 5,
          fmAmount: 0.0,
          modMode: 'fm'
        },
        'mixer-1': {
          ch1: 0.86,
          ch2: 0.34,
          ch3: 0.0,
          ch4: 0.0
        },
        'lfo-1': {
          rateA: 0.24,
          depthA: 0.42,
          waveA: 'sine',
          rateB: 3.6,
          depthB: 0.12,
          waveB: 'triangle'
        },
        'adsr-1': {
          attack: 0.006,
          decay: 0.28,
          sustain: 0.36,
          release: 0.24
        },
        'adsr-2': {
          attack: 0.008,
          decay: 0.22,
          sustain: 0.12,
          release: 0.18
        },
        'vcf-1': {
          mode: 'lowpass',
          cutoff: 5400,
          resonance: 1.8,
          cvAmount: 0.25
        },
        'folder-1': {
          mode: 'fold',
          drive: 0.26,
          symmetry: 0.18,
          tone: 11200,
          cvAmount: 0.9,
          dryWet: 1.0
        },
        'vca-1': {
          gainA: 0.0,
          gainB: 0.0
        },
        'fx-1': {
          delayTime: 0.369,
          feedback: 0.46,
          reverb: 0.44,
          dryWet: 0.36
        },
        'master-1': {
          volume: 0.82
        }
      }),
      cables: [
        { from: 'seq-1:pitch_out',    to: 'vco-1:pitch_in',    color: '#29b6f6' },
        { from: 'seq-1:pitch_out',    to: 'vco-2:pitch_in',    color: '#26c6da' },
        { from: 'seq-1:gate_out',     to: 'adsr-1:gate_in',    color: '#ffca28' },
        { from: 'seq-1:gate_out',     to: 'adsr-2:gate_in',    color: '#ffd54f' },
        { from: 'lfo-1:out_b',        to: 'vco-1:fm_in',       color: '#9ccc65' },
        { from: 'vco-1:audio_out',    to: 'mixer-1:in1',       color: '#ef5350' },
        { from: 'vco-2:audio_out',    to: 'mixer-1:in2',       color: '#ff7043' },
        { from: 'mixer-1:mix_out',    to: 'folder-1:audio_in', color: '#ec407a' },
        { from: 'adsr-2:env_out',     to: 'folder-1:fold_cv',  color: '#ab47bc' },
        { from: 'lfo-1:out_a',        to: 'folder-1:fold_cv',  color: '#66bb6a' },
        { from: 'folder-1:audio_out', to: 'vcf-1:audio_in',    color: '#ff7043' },
        { from: 'vcf-1:audio_out',    to: 'vca-1:in_a',        color: '#ef5350' },
        { from: 'adsr-1:env_out',     to: 'vca-1:cv_a',        color: '#5c6bc0' },
        { from: 'vca-1:out_a',        to: 'fx-1:audio_in',     color: '#29b6f6' },
        { from: 'fx-1:audio_out',     to: 'master-1:main_in',  color: '#66bb6a' }
      ]
    },

    ambient_drone: {
      id: 'ambient_drone',
      name: 'Ambient Drone',
      description: 'Schwebende analoge Flächen mit Quint-Stimmung, Ringmod-Obertönen, Dual-LFO-Bewegung und tiefem Hall.',
      autoPlay: false,
      modules: cloneLayout({
        'seq-1': buildSeq16Params({
          bpm: 72,
          gateLength: 0.72,
          glideTime: 0.28,
          length: 8,
          division: '1/4',
          notes:  [36, 36, 43, 48, 41, 36, 39, 43, 36, 36, 43, 48, 41, 36, 39, 43],
          ties:   [1, 3, 5],
          glides: [2, 4, 6]
        }),
        'vco-1': {
          waveform: 'sawtooth',
          coarse: -12,
          fine: -9,
          fmAmount: 0.08,
          modMode: 'fm'
        },
        'vco-2': {
          waveform: 'triangle',
          coarse: -5,
          fine: 8,
          fmAmount: 0.05,
          modMode: 'fm'
        },
        'mixer-1': {
          ch1: 0.54,
          ch2: 0.58,
          ch3: 0.28,
          ch4: 0.0
        },
        'lfo-1': {
          rateA: 0.11,
          depthA: 0.52,
          waveA: 'sine',
          rateB: 0.07,
          depthB: 0.28,
          waveB: 'triangle'
        },
        'adsr-1': {
          attack: 1.1,
          decay: 1.5,
          sustain: 0.8,
          release: 2.2
        },
        'adsr-2': {
          attack: 1.6,
          decay: 1.8,
          sustain: 0.6,
          release: 2.5
        },
        'vcf-1': {
          mode: 'lowpass',
          cutoff: 390,
          resonance: 6.4,
          cvAmount: 0.52
        },
        'vca-1': {
          gainA: 0.52,
          gainB: 0.0
        },
        'fx-1': {
          delayTime: 0.56,
          feedback: 0.64,
          reverb: 0.9,
          dryWet: 0.68
        },
        'master-1': {
          volume: 0.76
        }
      }),
      cables: [
        { from: 'vco-1:audio_out',  to: 'mixer-1:in1',     color: '#ef5350' },
        { from: 'vco-2:audio_out',  to: 'mixer-1:in2',     color: '#29b6f6' },
        { from: 'mixer-1:ring_out', to: 'mixer-1:in3',     color: '#ab47bc' },
        { from: 'lfo-1:out_b',      to: 'vco-1:fm_in',     color: '#9ccc65' },
        { from: 'mixer-1:mix_out',  to: 'vcf-1:audio_in',  color: '#ff7043' },
        { from: 'lfo-1:out_a',      to: 'vcf-1:cutoff_cv', color: '#66bb6a' },
        { from: 'vcf-1:audio_out',  to: 'vca-1:in_a',      color: '#ec407a' },
        { from: 'lfo-1:out_b',      to: 'vca-1:cv_a',      color: '#26c6da' },
        { from: 'vca-1:out_a',      to: 'fx-1:audio_in',   color: '#5c6bc0' },
        { from: 'fx-1:audio_out',   to: 'master-1:main_in', color: '#66bb6a' }
      ]
    },

    fm_scifi: {
      id: 'fm_scifi',
      name: 'FM Sci-Fi',
      description: 'West-Coast Audio-Rate FM mit 16-Step-Glides, dynamischem FM-Index über VCA-2 und Bandpass-Sweep.',
      autoPlay: true,
      modules: cloneLayout({
        'seq-1': buildSeq16Params({
          bpm: 118,
          gateLength: 0.5,
          glideTime: 0.145,
          length: 16,
          division: '1/8',
          notes:  [52, 59, 55, 60, 57, 51, 64, 47, 52, 55, 62, 64, 59, 55, 52, 47],
          rests:  [5, 13],
          ties:   [1, 6, 11],
          glides: [3, 6, 10, 11, 15]
        }),
        'vco-1': {
          waveform: 'sine',
          coarse: 0,
          fine: 0,
          fmAmount: 0.72,
          modMode: 'fm'
        },
        'vco-2': {
          waveform: 'sine',
          coarse: 19,
          fine: 14,
          fmAmount: 0.22,
          modMode: 'fm'
        },
        'mixer-1': {
          ch1: 0.92,
          ch2: 0.44,
          ch3: 0.56,
          ch4: 0.0
        },
        'lfo-1': {
          rateA: 5.2,
          depthA: 0.24,
          waveA: 'sine',
          rateB: 0.32,
          depthB: 0.58,
          waveB: 'sawtooth'
        },
        'adsr-1': {
          attack: 0.005,
          decay: 0.52,
          sustain: 0.34,
          release: 0.65
        },
        'adsr-2': {
          attack: 0.004,
          decay: 0.22,
          sustain: 0.08,
          release: 0.24
        },
        'vcf-1': {
          mode: 'bandpass',
          cutoff: 960,
          resonance: 2.6,
          cvAmount: 0.48
        },
        'vca-1': {
          gainA: 0.0,
          gainB: 0.22
        },
        'fx-1': {
          delayTime: 0.38,
          feedback: 0.56,
          reverb: 0.62,
          dryWet: 0.52
        },
        'master-1': {
          volume: 0.88
        }
      }),
      cables: [
        { from: 'seq-1:pitch_out',  to: 'vco-1:pitch_in',  color: '#29b6f6' },
        { from: 'seq-1:pitch_out',  to: 'vco-2:pitch_in',  color: '#26c6da' },
        { from: 'seq-1:gate_out',   to: 'adsr-1:gate_in',  color: '#ffca28' },
        { from: 'seq-1:gate_out',   to: 'adsr-2:gate_in',  color: '#ffd54f' },
        { from: 'lfo-1:out_a',      to: 'vco-2:fm_in',     color: '#9ccc65' },
        // VCA-2 dynamically shapes the FM modulation index of VCO-2 -> VCO-1!
        { from: 'vco-2:audio_out',  to: 'vca-1:in_b',      color: '#ff7043' },
        { from: 'adsr-2:env_out',   to: 'vca-1:cv_b',      color: '#ab47bc' },
        { from: 'vca-1:out_b',      to: 'vco-1:fm_in',     color: '#ec407a' },
        // Mix FM Carrier + Ring Mod sidebands
        { from: 'vco-1:audio_out',  to: 'mixer-1:in1',     color: '#ef5350' },
        { from: 'vco-2:audio_out',  to: 'mixer-1:in2',     color: '#5c6bc0' },
        { from: 'mixer-1:ring_out', to: 'mixer-1:in3',     color: '#ab47bc' },
        { from: 'mixer-1:mix_out',  to: 'vcf-1:audio_in',  color: '#ef5350' },
        { from: 'lfo-1:out_b',      to: 'vcf-1:cutoff_cv', color: '#66bb6a' },
        { from: 'vcf-1:audio_out',  to: 'vca-1:in_a',      color: '#ff7043' },
        { from: 'adsr-1:env_out',   to: 'vca-1:cv_a',      color: '#29b6f6' },
        { from: 'vca-1:out_a',      to: 'fx-1:audio_in',   color: '#26c6da' },
        { from: 'fx-1:audio_out',   to: 'master-1:main_in', color: '#66bb6a' }
      ]
    },

    berlin_lead: {
      id: 'berlin_lead',
      name: 'Berlin School Lead',
      description: 'Hypnotische 16-Step-Sequenz mit gebundenen Phrasen, Oktav-Glides und Dotted-Stereo-Delay.',
      autoPlay: true,
      modules: cloneLayout({
        'seq-1': buildSeq16Params({
          bpm: 116,
          gateLength: 0.62,
          glideTime: 0.095,
          length: 16,
          division: '1/16',
          notes:  [45, 52, 57, 60, 59, 55, 52, 50, 45, 52, 57, 64, 62, 60, 57, 52],
          rests:  [7],
          ties:   [3, 11, 12],
          glides: [3, 11, 14]
        }),
        'vco-1': {
          waveform: 'sawtooth',
          coarse: 0,
          fine: -9,
          fmAmount: 0.0,
          modMode: 'fm'
        },
        'vco-2': {
          waveform: 'square',
          coarse: 0,
          fine: 9,
          fmAmount: 0.58,
          modMode: 'pwm'
        },
        'mixer-1': {
          ch1: 0.65,
          ch2: 0.58,
          ch3: 0.0,
          ch4: 0.0
        },
        'lfo-1': {
          rateA: 0.62,
          depthA: 0.72,
          waveA: 'triangle',
          rateB: 0.19,
          depthB: 0.36,
          waveB: 'sine'
        },
        'adsr-1': {
          attack: 0.008,
          decay: 0.24,
          sustain: 0.42,
          release: 0.22
        },
        'adsr-2': {
          attack: 0.005,
          decay: 0.18,
          sustain: 0.18,
          release: 0.18
        },
        'vcf-1': {
          mode: 'lowpass',
          cutoff: 480,
          resonance: 5.4,
          cvAmount: 0.68
        },
        'vca-1': {
          gainA: 0.0,
          gainB: 0.0
        },
        'fx-1': {
          delayTime: 0.388,
          feedback: 0.52,
          reverb: 0.48,
          dryWet: 0.44
        },
        'master-1': {
          volume: 0.80
        }
      }),
      cables: [
        { from: 'seq-1:pitch_out',  to: 'vco-1:pitch_in',  color: '#29b6f6' },
        { from: 'seq-1:pitch_out',  to: 'vco-2:pitch_in',  color: '#26c6da' },
        { from: 'seq-1:gate_out',   to: 'adsr-1:gate_in',  color: '#ffca28' },
        { from: 'seq-1:gate_out',   to: 'adsr-2:gate_in',  color: '#ffd54f' },
        { from: 'lfo-1:out_a',      to: 'vco-2:fm_in',     color: '#9ccc65' },
        { from: 'vco-1:audio_out',  to: 'mixer-1:in1',     color: '#ef5350' },
        { from: 'vco-2:audio_out',  to: 'mixer-1:in2',     color: '#ff7043' },
        { from: 'mixer-1:mix_out',  to: 'vcf-1:audio_in',  color: '#ec407a' },
        { from: 'adsr-2:env_out',   to: 'vcf-1:cutoff_cv', color: '#ab47bc' },
        { from: 'lfo-1:out_b',      to: 'vcf-1:cutoff_cv', color: '#66bb6a' },
        { from: 'vcf-1:audio_out',  to: 'vca-1:in_a',      color: '#ef5350' },
        { from: 'adsr-1:env_out',   to: 'vca-1:cv_a',      color: '#5c6bc0' },
        { from: 'vca-1:out_a',      to: 'fx-1:audio_in',   color: '#29b6f6' },
        { from: 'fx-1:audio_out',   to: 'master-1:main_in', color: '#66bb6a' }
      ]
    },

    init_clear: {
      id: 'init_clear',
      name: 'Init / Clear All',
      description: 'Leeres Rack ohne Patchkabel — alle Module auf Standardwerte zurückgesetzt.',
      autoPlay: false,
      modules: cloneLayout({}),
      cables: []
    },

    generative_groovebox: {
      id: 'generative_groovebox',
      name: 'Generative Groovebox (Euclid + Turing + Drums)',
      description: 'Autonome Polyrhythmus-Groovebox: Euklidische Drums, Turing-Quantizer-Melodie, Noise S&H & Cloud Shimmer.',
      autoPlay: true,
      modules: [
        // Row 0
        {
          id: 'euclid-1', type: 'euclid', title: 'EUCLID & DIV', row: 0,
          params: { steps: 16, hits: 5, rotate: 0, divider: 4, internalClock: false, bpm: 126 }
        },
        {
          id: 'turing-1', type: 'turing', title: 'TURING & QUANT', row: 0,
          params: { lock: 0.84, length: 8, range: 1.8, scale: 'penta', root: 0 }
        },
        {
          id: 'noise-1', type: 'noise_sh', title: 'NOISE & S&H', row: 0,
          params: { range: 0.72, slew: 0.055 }
        },
        {
          id: 'vco-1', type: 'vco', title: 'VCO-1', row: 0,
          params: { waveform: 'sawtooth', coarse: 0, fine: 0, fmAmount: 0.0, modMode: 'fm' }
        },
        {
          id: 'drum-1', type: 'drum', title: 'ANALOG DRUMS', row: 0,
          params: { kickTune: 50, kickDecay: 0.36, kickPunch: 0.82, percMode: 'hat', percTone: 4800, percDecay: 0.095 }
        },
        {
          id: 'mixer-1', type: 'mixer', title: 'MIX-4 / RING', row: 0,
          params: { ch1: 0.78, ch2: 0.86, ch3: 0.0, ch4: 0.0 }
        },
        // Row 1
        {
          id: 'adsr-1', type: 'adsr', title: 'ADSR-1 (AMP)', row: 1,
          params: { attack: 0.005, decay: 0.22, sustain: 0.18, release: 0.18 }
        },
        {
          id: 'adsr-2', type: 'adsr', title: 'ADSR-2 (VCF)', row: 1,
          params: { attack: 0.004, decay: 0.19, sustain: 0.08, release: 0.15 }
        },
        {
          id: 'vcf-1', type: 'vcf', title: 'MULTIMODE VCF', row: 1,
          params: { mode: 'lowpass', cutoff: 420, resonance: 7.4, cvAmount: 0.68 }
        },
        {
          id: 'folder-1', type: 'folder', title: 'DRIVE & FOLDER', row: 1,
          params: { mode: 'fold', drive: 0.35, symmetry: 0.12, tone: 9200, cvAmount: 0.4, dryWet: 0.62 }
        },
        {
          id: 'vca-1', type: 'vca', title: 'DUAL VCA', row: 1,
          params: { gainA: 0.0, gainB: 0.0 }
        },
        {
          id: 'shimmer-1', type: 'shimmer', title: 'CLOUD SHIMMER', row: 1,
          params: { size: 0.34, shimmer: 0.54, density: 0.65, dryWet: 0.42, freeze: false }
        },
        {
          id: 'master-1', type: 'master', title: 'SCOPE & MASTER', row: 1,
          params: { volume: 0.84, scopeMode: 'fft' }
        }
      ],
      cables: [
        // Polyrhythmic triggers: Euclid -> Turing Clock & Drums!
        { from: 'euclid-1:euclid_out', to: 'turing-1:clk_in',    color: '#ffca28' },
        { from: 'euclid-1:div_out',    to: 'drum-1:kick_in',     color: '#ffd54f' },
        { from: 'euclid-1:inv_out',    to: 'drum-1:perc_in',     color: '#ffb300' },
        { from: 'euclid-1:euclid_out', to: 'noise-1:trig_in',    color: '#ffca28' },
        // Turing Machine quantized melody -> VCO-1 + ADSRs
        { from: 'turing-1:pitch_out',  to: 'vco-1:pitch_in',     color: '#29b6f6' },
        { from: 'turing-1:gate_out',   to: 'adsr-1:gate_in',     color: '#ffd54f' },
        { from: 'turing-1:gate_out',   to: 'adsr-2:gate_in',     color: '#ffca28' },
        // Synth Voice: VCO -> Folder -> VCF -> VCA -> Cloud Shimmer -> Mixer CH1
        { from: 'vco-1:audio_out',     to: 'folder-1:audio_in',  color: '#ef5350' },
        { from: 'folder-1:audio_out',  to: 'vcf-1:audio_in',     color: '#ff7043' },
        { from: 'adsr-2:env_out',      to: 'vcf-1:cutoff_cv',    color: '#ab47bc' },
        { from: 'noise-1:sh_out',      to: 'vcf-1:cutoff_cv',    color: '#66bb6a' },
        { from: 'vcf-1:audio_out',     to: 'vca-1:in_a',         color: '#ec407a' },
        { from: 'adsr-1:env_out',      to: 'vca-1:cv_a',         color: '#5c6bc0' },
        { from: 'vca-1:out_a',         to: 'shimmer-1:audio_in', color: '#29b6f6' },
        { from: 'shimmer-1:audio_out', to: 'mixer-1:in1',        color: '#26c6da' },
        // Drums -> Mixer CH2 -> Master Scope
        { from: 'drum-1:mix_out',      to: 'mixer-1:in2',        color: '#ff9800' },
        { from: 'mixer-1:mix_out',     to: 'master-1:main_in',   color: '#66bb6a' }
      ]
    },

    midi_keyboard: {
      id: 'midi_keyboard',
      name: 'MIDI / Keyboard Synth (A–K spielbar)',
      description: 'Live spielbarer Dual-VCO-Monosynth mit MIDI-to-CV (USB-MIDI & PC-Tasten A–K), Wavefolder & Cloud Shimmer.',
      autoPlay: false,
      modules: [
        // Row 0
        {
          id: 'midi-1', type: 'midi_cv', title: 'MIDI / KEY CV', row: 0,
          params: { octave: 3, glide: 0.035, modWheel: 0.25 }
        },
        {
          id: 'vco-1', type: 'vco', title: 'VCO-1', row: 0,
          params: { waveform: 'sawtooth', coarse: 0, fine: -8, fmAmount: 0.0, modMode: 'fm' }
        },
        {
          id: 'vco-2', type: 'vco', title: 'VCO-2', row: 0,
          params: { waveform: 'square', coarse: 0, fine: 8, fmAmount: 0.45, modMode: 'pwm' }
        },
        {
          id: 'mixer-1', type: 'mixer', title: 'MIX-4 / RING', row: 0,
          params: { ch1: 0.72, ch2: 0.56, ch3: 0.0, ch4: 0.0 }
        },
        {
          id: 'lfo-1', type: 'lfo', title: 'DUAL LFO', row: 0,
          params: { rateA: 0.55, depthA: 0.6, waveA: 'triangle', rateB: 4.8, depthB: 0.14, waveB: 'sine' }
        },
        {
          id: 'shimmer-1', type: 'shimmer', title: 'CLOUD SHIMMER', row: 0,
          params: { size: 0.38, shimmer: 0.58, density: 0.66, dryWet: 0.45, freeze: false }
        },
        // Row 1
        {
          id: 'adsr-1', type: 'adsr', title: 'ADSR-1 (AMP)', row: 1,
          params: { attack: 0.012, decay: 0.35, sustain: 0.62, release: 0.55 }
        },
        {
          id: 'adsr-2', type: 'adsr', title: 'ADSR-2 (VCF)', row: 1,
          params: { attack: 0.015, decay: 0.42, sustain: 0.22, release: 0.4 }
        },
        {
          id: 'vcf-1', type: 'vcf', title: 'MULTIMODE VCF', row: 1,
          params: { mode: 'lowpass', cutoff: 640, resonance: 4.8, cvAmount: 0.65 }
        },
        {
          id: 'folder-1', type: 'folder', title: 'DRIVE & FOLDER', row: 1,
          params: { mode: 'tube', drive: 0.32, symmetry: 0.1, tone: 8800, cvAmount: 0.65, dryWet: 0.55 }
        },
        {
          id: 'vca-1', type: 'vca', title: 'DUAL VCA', row: 1,
          params: { gainA: 0.0, gainB: 0.0 }
        },
        {
          id: 'fx-1', type: 'fx', title: 'STEREO FX', row: 1,
          params: { delayTime: 0.36, feedback: 0.44, reverb: 0.42, dryWet: 0.32 }
        },
        {
          id: 'master-1', type: 'master', title: 'SCOPE & MASTER', row: 1,
          params: { volume: 0.82, scopeMode: 'xy' }
        }
      ],
      cables: [
        { from: 'midi-1:pitch_out',   to: 'vco-1:pitch_in',    color: '#29b6f6' },
        { from: 'midi-1:pitch_out',   to: 'vco-2:pitch_in',    color: '#26c6da' },
        { from: 'midi-1:gate_out',    to: 'adsr-1:gate_in',    color: '#ffca28' },
        { from: 'midi-1:gate_out',    to: 'adsr-2:gate_in',    color: '#ffd54f' },
        { from: 'midi-1:mod_out',     to: 'folder-1:fold_cv',  color: '#ab47bc' },
        { from: 'lfo-1:out_a',        to: 'vco-2:fm_in',       color: '#9ccc65' },
        { from: 'vco-1:audio_out',    to: 'mixer-1:in1',       color: '#ef5350' },
        { from: 'vco-2:audio_out',    to: 'mixer-1:in2',       color: '#ff7043' },
        { from: 'mixer-1:mix_out',    to: 'vcf-1:audio_in',    color: '#ec407a' },
        { from: 'adsr-2:env_out',     to: 'vcf-1:cutoff_cv',   color: '#ab47bc' },
        { from: 'vcf-1:audio_out',    to: 'folder-1:audio_in', color: '#ff7043' },
        { from: 'folder-1:audio_out', to: 'vca-1:in_a',        color: '#ef5350' },
        { from: 'adsr-1:env_out',     to: 'vca-1:cv_a',        color: '#5c6bc0' },
        { from: 'vca-1:out_a',        to: 'shimmer-1:audio_in',color: '#29b6f6' },
        { from: 'shimmer-1:audio_out',to: 'fx-1:audio_in',     color: '#26c6da' },
        { from: 'fx-1:audio_out',     to: 'master-1:main_in',  color: '#66bb6a' }
      ]
    },

    physical_rings: {
      id: 'physical_rings',
      name: 'Physical Pluck & Maths Clouds',
      description: 'Gezupfte Rings-Resonator-Saiten mit Euklid-Polyrhythmus, Dual-Maths-Cycle, Auto-Panning, Chorus & Shimmer.',
      autoPlay: true,
      modules: [
        // Row 0 (94 HP)
        {
          id: 'euclid-1', type: 'euclid', title: 'EUCLID & DIV', row: 0,
          params: { steps: 16, hits: 7, rotate: 0, divider: 4, internalClock: false, bpm: 112 }
        },
        {
          id: 'turing-1', type: 'turing', title: 'TURING & QUANT', row: 0,
          params: { lock: 0.88, length: 8, range: 2.0, scale: 'penta', root: 0 }
        },
        {
          id: 'resonator-1', type: 'resonator', title: 'RESONATOR PLUCK', row: 0,
          params: { model: 'string', tune: 0, damping: 0.74, brightness: 0.68, structure: 0.22 }
        },
        {
          id: 'chord-1', type: 'chord_vco', title: 'SUPER & CHORD', row: 0,
          params: { mode: 'formant', coarse: -12, morph: 0.35, cvAmount: 0.65, level: 0.52 }
        },
        {
          id: 'maths-1', type: 'maths', title: 'DUAL MATHS', row: 0,
          params: { rise1: 0.65, fall1: 1.4, cycle1: true, atten1: 0.8, rise2: 0.25, fall2: 0.85, cycle2: true, atten2: -0.6 }
        },
        {
          id: 'mixer-1', type: 'mixer', title: 'MIX-4 / RING', row: 0,
          params: { ch1: 0.85, ch2: 0.42, ch3: 0.0, ch4: 0.0 }
        },
        // Row 1 (98 HP)
        {
          id: 'adsr-1', type: 'adsr', title: 'ADSR-1', row: 1,
          params: { attack: 0.01, decay: 0.4, sustain: 0.35, release: 0.5 }
        },
        {
          id: 'vcf-1', type: 'vcf', title: 'MULTIMODE VCF', row: 1,
          params: { mode: 'lowpass', cutoff: 1450, resonance: 3.4, cvAmount: 0.55 }
        },
        {
          id: 'logic-1', type: 'logic_pan', title: 'LOGIC & PAN', row: 1,
          params: { logicOp: 'xor', pan: 0.0, panCv: 0.85 }
        },
        {
          id: 'chorus-1', type: 'chorus', title: 'CHORUS & PHASER', row: 1,
          params: { mode: 'chorus', rate: 0.48, depth: 0.72, feedback: 0.28, dryWet: 0.55 }
        },
        {
          id: 'shimmer-1', type: 'shimmer', title: 'CLOUD SHIMMER', row: 1,
          params: { size: 0.42, shimmer: 0.64, density: 0.74, dryWet: 0.52, freeze: false }
        },
        {
          id: 'fx-1', type: 'fx', title: 'STEREO FX', row: 1,
          params: { delayTime: 0.402, feedback: 0.46, reverb: 0.42, dryWet: 0.32 }
        },
        {
          id: 'master-1', type: 'master', title: 'SCOPE & MASTER', row: 1,
          params: { volume: 0.84, scopeMode: 'xy' }
        }
      ],
      cables: [
        { from: 'euclid-1:euclid_out',  to: 'turing-1:clk_in',     color: '#ffca28' },
        { from: 'euclid-1:euclid_out',  to: 'resonator-1:strum_in',color: '#ffd54f' },
        { from: 'turing-1:pitch_out',   to: 'resonator-1:pitch_in',color: '#29b6f6' },
        { from: 'maths-1:out1',         to: 'chord-1:morph_cv',    color: '#ab47bc' },
        { from: 'maths-1:sum_out',      to: 'logic-1:pan_cv',      color: '#66bb6a' },
        { from: 'maths-1:out2',         to: 'vcf-1:cutoff_cv',     color: '#9ccc65' },
        { from: 'resonator-1:audio_out',to: 'logic-1:audio_in',    color: '#ef5350' },
        { from: 'logic-1:audio_out',    to: 'mixer-1:in1',         color: '#ff7043' },
        { from: 'chord-1:audio_out',    to: 'vcf-1:audio_in',      color: '#ec407a' },
        { from: 'vcf-1:audio_out',      to: 'mixer-1:in2',         color: '#5c6bc0' },
        { from: 'mixer-1:mix_out',      to: 'chorus-1:audio_in',   color: '#29b6f6' },
        { from: 'chorus-1:audio_out',   to: 'shimmer-1:audio_in',  color: '#26c6da' },
        { from: 'shimmer-1:audio_out',  to: 'fx-1:audio_in',       color: '#ab47bc' },
        { from: 'fx-1:audio_out',       to: 'master-1:main_in',    color: '#66bb6a' }
      ]
    },

    dub_chord_break: {
      id: 'dub_chord_break',
      name: 'Dub Chord & Break Slicer',
      description: 'Minor-7th Dub-Techno-Chords durch 6-Stage-Phaser + Breakbeat-Slicer über XOR-Gate-Logik.',
      autoPlay: true,
      modules: [
        // Row 0 (97 HP)
        {
          id: 'seq-1', type: 'seq16', title: '16-STEP SEQ', row: 0,
          params: buildSeq16Params({
            bpm: 124, gateLength: 0.45, glideTime: 0.06, length: 16, division: '1/16',
            notes:   [36, 36, 36, 39, 36, 36, 43, 36, 34, 34, 34, 41, 36, 36, 43, 39],
            rests:   [1, 2, 4, 5, 7, 9, 10, 12, 13, 15],
            ties:    [],
            glides:  [],
            accents: [0, 6, 11]
          })
        },
        {
          id: 'chord-1', type: 'chord_vco', title: 'SUPER & CHORD', row: 0,
          params: { mode: 'chord', coarse: 0, morph: 0.62, cvAmount: 0.35, level: 0.72 }
        },
        {
          id: 'sampler-1', type: 'sampler', title: 'SAMPLE SLICER', row: 0,
          params: { bank: 'break', start: 0.0, pitch: 0, decay: 0.42, reverse: false }
        },
        {
          id: 'euclid-1', type: 'euclid', title: 'EUCLID & DIV', row: 0,
          params: { steps: 16, hits: 6, rotate: 2, divider: 4, internalClock: false, bpm: 124 }
        },
        {
          id: 'mixer-1', type: 'mixer', title: 'MIX-4 / RING', row: 0,
          params: { ch1: 0.78, ch2: 0.85, ch3: 0.0, ch4: 0.0 }
        },
        // Row 1 (99 HP)
        {
          id: 'adsr-1', type: 'adsr', title: 'ADSR-1 (DUB)', row: 1,
          params: { attack: 0.006, decay: 0.26, sustain: 0.08, release: 0.30 }
        },
        {
          id: 'vcf-1', type: 'vcf', title: 'MULTIMODE VCF', row: 1,
          params: { mode: 'lowpass', cutoff: 340, resonance: 6.2, cvAmount: 0.72 }
        },
        {
          id: 'logic-1', type: 'logic_pan', title: 'LOGIC & PAN', row: 1,
          params: { logicOp: 'xor', pan: 0.0, panCv: 0.0 }
        },
        {
          id: 'vca-1', type: 'vca', title: 'DUAL VCA', row: 1,
          params: { gainA: 0.0, gainB: 0.0 }
        },
        {
          id: 'chorus-1', type: 'chorus', title: 'CHORUS & PHASER', row: 1,
          params: { mode: 'phaser', rate: 0.34, depth: 0.78, feedback: 0.56, dryWet: 0.65 }
        },
        {
          id: 'fx-1', type: 'fx', title: 'STEREO FX', row: 1,
          params: { delayTime: 0.363, feedback: 0.62, reverb: 0.55, dryWet: 0.48 }
        },
        {
          id: 'master-1', type: 'master', title: 'SCOPE & MASTER', row: 1,
          params: { volume: 0.82, scopeMode: 'wave' }
        }
      ],
      cables: [
        // SEQ-16 drives Dub Chords & clocks Euclid
        { from: 'seq-1:pitch_out',    to: 'chord-1:pitch_in',   color: '#29b6f6' },
        { from: 'seq-1:gate_out',     to: 'adsr-1:gate_in',     color: '#ffca28' },
        { from: 'seq-1:clk_out',      to: 'euclid-1:clk_in',    color: '#ffb300' },
        // Boolean XOR Logic: (SEQ Gate XOR Euclid Hits) triggers Breakbeat Slicer!
        { from: 'seq-1:gate_out',     to: 'logic-1:gate_a',     color: '#ffca28' },
        { from: 'euclid-1:euclid_out',to: 'logic-1:gate_b',     color: '#ffd54f' },
        { from: 'logic-1:logic_out',  to: 'sampler-1:trig_in',  color: '#ff9800' },
        // Dub Chord Chain -> Phaser -> Dub Stereo Delay -> Mixer CH1
        { from: 'chord-1:audio_out',  to: 'vcf-1:audio_in',     color: '#ef5350' },
        { from: 'adsr-1:env_out',     to: 'vcf-1:cutoff_cv',    color: '#ab47bc' },
        { from: 'vcf-1:audio_out',    to: 'vca-1:in_a',         color: '#ff7043' },
        { from: 'adsr-1:env_out',     to: 'vca-1:cv_a',         color: '#5c6bc0' },
        { from: 'vca-1:out_a',        to: 'chorus-1:audio_in',  color: '#ec407a' },
        { from: 'chorus-1:audio_out', to: 'fx-1:audio_in',      color: '#29b6f6' },
        { from: 'fx-1:audio_out',     to: 'mixer-1:in1',        color: '#26c6da' },
        // Sliced Breakbeat -> Mixer CH2 -> Master Scope
        { from: 'sampler-1:audio_out',to: 'mixer-1:in2',        color: '#ff9800' },
        { from: 'mixer-1:mix_out',    to: 'master-1:main_in',   color: '#66bb6a' }
      ]
    }
  };

  // ---------------------------------------------------------------------------
  // Patch JSON Serialization & Validation
  // ---------------------------------------------------------------------------
  const PatchSerializer = {
    SCHEMA_VERSION: 1,

    exportPatch(rackState, name = 'Custom Eurorack Patch') {
      return {
        schema: 'eurorack-modular-web-patch',
        version: this.SCHEMA_VERSION,
        name,
        exportedAt: new Date().toISOString(),
        autoPlay: Boolean(rackState.autoPlay),
        modules: rackState.modules.map((m) => ({
          id: m.id,
          type: m.type,
          title: m.title,
          row: typeof m.row === 'number' ? m.row : 0,
          params: { ...m.params }
        })),
        cables: rackState.cables.map((c) => ({
          from: c.fromPortId,
          to: c.toPortId,
          color: c.color || undefined
        }))
      };
    },

    validatePatch(raw) {
      if (!raw || typeof raw !== 'object') {
        throw new Error('Ungültige JSON-Struktur (Objekt erwartet).');
      }
      if (!Array.isArray(raw.modules) || raw.modules.length === 0) {
        throw new Error('Patch enthält keine gültige Modulliste ("modules").');
      }
      const catalog = Eurorack.MODULE_CATALOG;
      const seenIds = new Set();

      for (const m of raw.modules) {
        if (!m || typeof m.id !== 'string' || !m.id.trim()) {
          throw new Error('Ein Modul besitzt keine gültige ID.');
        }
        if (seenIds.has(m.id)) {
          throw new Error(`Doppelte Modul-ID im Patch: ${m.id}`);
        }
        seenIds.add(m.id);
        if (!catalog[m.type]) {
          throw new Error(`Unbekannter Modultyp im Patch: "${m.type}"`);
        }
      }

      if (raw.cables !== undefined && !Array.isArray(raw.cables)) {
        throw new Error('Ungültige Kabelliste ("cables" muss ein Array sein).');
      }

      return {
        name: typeof raw.name === 'string' ? raw.name : 'Importierter Patch',
        autoPlay: Boolean(raw.autoPlay),
        modules: raw.modules.map((m) => ({
          id: m.id,
          type: m.type,
          title: typeof m.title === 'string' ? m.title : catalog[m.type].defaultTitle,
          row: typeof m.row === 'number' ? m.row : 0,
          params: m.params && typeof m.params === 'object' ? { ...m.params } : {}
        })),
        cables: (raw.cables || [])
          .filter((c) => c && typeof c.from === 'string' && typeof c.to === 'string')
          .map((c) => ({ from: c.from, to: c.to, color: c.color }))
      };
    }
  };

  // ---------------------------------------------------------------------------
  // Persistent User Presets & Session Auto-Save (localStorage)
  // ---------------------------------------------------------------------------
  const USER_PRESETS_KEY = 'eurorack_user_presets_v1';
  const AUTOSAVE_KEY = 'eurorack_autosave_v1';

  const UserPresetStore = {
    list() {
      try {
        const raw = global.localStorage.getItem(USER_PRESETS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
      } catch (_e) {
        return [];
      }
    },

    save(name, patchPayload) {
      const list = this.list();
      const id = `user_${Date.now()}`;
      const entry = {
        id,
        name: name.trim() || 'Mein Patch',
        savedAt: new Date().toISOString(),
        data: patchPayload
      };
      list.unshift(entry);
      try {
        global.localStorage.setItem(USER_PRESETS_KEY, JSON.stringify(list.slice(0, 30)));
      } catch (_e) {}
      return entry;
    },

    remove(id) {
      const next = this.list().filter((p) => p.id !== id);
      try {
        global.localStorage.setItem(USER_PRESETS_KEY, JSON.stringify(next));
      } catch (_e) {}
      return next;
    },

    getById(id) {
      return this.list().find((p) => p.id === id) || null;
    },

    saveAutoSession(patchPayload) {
      try {
        global.localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(patchPayload));
      } catch (_e) {}
    },

    loadAutoSession() {
      try {
        const raw = global.localStorage.getItem(AUTOSAVE_KEY);
        return raw ? PatchSerializer.validatePatch(JSON.parse(raw)) : null;
      } catch (_e) {
        return null;
      }
    }
  };

  Eurorack.DEFAULT_RACK_LAYOUT = DEFAULT_RACK_LAYOUT;
  Eurorack.PRESETS = PRESETS;
  Eurorack.PatchSerializer = PatchSerializer;
  Eurorack.UserPresetStore = UserPresetStore;
})(window);
