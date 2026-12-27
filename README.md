# EURORACK-6U — Browser-Based Modular Synthesizer Studio

A full-featured, zero-dependency **Eurorack Modular Synthesizer Studio** built with the **Web Audio API**, **HTML5**, **CSS3**, and modern **Vanilla JavaScript (ES6+)**. Works directly from `index.html` (`file://`), any static web server, or **GitHub Pages** — no build step required.

![EURORACK-6U Acid Bassline (303) — Dark Anodized Theme](screenshots/01-acid-bassline-303.png)

---

## Screenshots Gallery

| Acid Bassline (303) · Dark Anodized & WAVE Scope | West-Coast Wavefold · Buchla Vintage Gold |
| :---: | :---: |
| ![Acid Bassline 303](screenshots/01-acid-bassline-303.png) | ![West-Coast Wavefold Buchla](screenshots/02-westcoast-wavefold-buchla.png) |

| Generative Groovebox · Euclid, Turing, Drums & FFT Spectrum | Physical Pluck & Maths · Cyber Acid Neon & XY Scope |
| :---: | :---: |
| ![Generative Groovebox FFT](screenshots/03-generative-groovebox-fft.png) | ![Physical Pluck Maths Cyber](screenshots/04-physical-pluck-maths-cyber.png) |

| Dub Chord & Break Slicer · Doepfer Classic Silver | MIDI / Keyboard Synth (A–K) · Live Mini Piano & XY Scope |
| :---: | :---: |
| ![Dub Chord Slicer Silver](screenshots/05-dub-chord-slicer-silver.png) | ![MIDI Keyboard XY](screenshots/06-midi-keyboard-xy.png) |

---

## Highlights

- **24 Authentic Eurorack DSP Modules** cleanly decoupled from UI and SVG cable rendering.
- **Tactile Eurorack Hardware UI:** Custom vertical-drag rotary potentiometers (`Shift` for 5× fine tuning, double-click reset, mouse wheel stepping, live floating HUD), corner mounting screws, brushed aluminum rails, and **4 switchable hardware themes** (*Dark Anodized*, *Doepfer Classic Silver*, *Buchla Vintage Gold*, *Cyber Acid Neon*).
- **Physics-Based SVG Patch Cables:** Drag-and-drop patching between compatible jacks (`Audio/CV Out ↔ In`, `Gate Out ↔ In`) with realistic cubic Bézier catenary sag, drop shadows, 3.5 mm plugs, **live signal-flow glow**, cable opacity control, click-to-unpatch, and right-click jack disconnect.
- **Dynamic 6U / 9U Rack:** Add any of the 24 modules into Row 1, Row 2, or an expandable Row 3 (9U) and drag-and-drop reorder modules with real-time SVG cable recalculation.
- **Studio Workflow:** **Scene Morphing (`A ↔ B`)**, **40-step Undo / Redo (`Ctrl+Z` / `Ctrl+Y`)**, **16-Bit Stereo WAV Recorder (`REC WAV`)**, permanent browser **User Presets** (`localStorage`), **JSON Patch Export / Import**, and an **Interactive Step-by-Step Patch Guide (`? GUIDE`)**.

---

## Included Modules (24)

### Sequencers, Clocks & Control
1. **16-STEP SEQ (`SEQ-16`)** — Lookahead Web Audio scheduler, BPM (40–240), Clock Div (`1/4`, `1/8`, `1/16`), Pattern Length (`1–16`), per-step **REST (`R`)**, **TIE (`T`)**, **GLIDE (`G`)**, and **TB-303 ACCENT (`A`)** + `ACCENT CV`, `CLK OUT`, `RESET IN`, and live `RND / MUT / ◀ / ▶` pattern tools.
2. **CLOCK & 8-STEP SEQ (`SEQ-8`)** — Compact 8-step pitch & gate sequencer.
3. **EUCLID & DIV** — Bjorklund Euclidean rhythm generator with circular SVG polygon display, `STEPS / HITS / ROT`, internal/external clock, `EUCLID`, `INV OUT`, and Clock Divider (`/2`, `/3`, `/4`, `/8`).
4. **TURING & QUANT** — Probabilistic 16-bit shift register (`LOCK`, `LEN`, `OCT`) with built-in musical scale quantizer (`MIN`, `PNT`, `PHR`, `DOR`, `CHR`).
5. **MIDI / KEY CV** — Web MIDI API support (Pitch Bend, CC1 Modwheel) + playable 1-octave mini piano (`A–K` PC keyboard + `Z/X` octave shift) → `PITCH CV`, `GATE OUT`, `VEL CV`, `MOD CV`.

### Sound Sources
6. **VCO-1 & VCO-2** — Sawtooth, Square, Triangle, Sine, Coarse/Fine tune, 1V/Oct `PITCH CV`, switchable Audio-Rate Linear FM and analog-modeled PWM.
7. **SUPER & CHORD** — 5-voice Stereo SuperSaw, 4-voice polyphonic Chord Oscillator (`OCT / 5TH / MIN / MAJ / MIN7 / MAJ7 / SUS4`), and Vocal Formant Morph (`A–E–I–O–U`) with `MORPH CV`.
8. **RESONATOR PLUCK** — Modal physical modeling resonator (*String*, *Bell*, *Marimba*) with `STRUM IN` and external `EXCITE IN`.
9. **ANALOG DRUMS** — Dual percussion voice: 808/909 pitch-swept Kick + switchable Snare / Hi-Hat.
10. **SAMPLE SLICER** — 3 built-in synthesized studio banks (`BRK`, `CHD`, `VOC`) + drag-and-drop `.wav`/`.mp3` loader with waveform display, `START` slice marker, `PITCH CV`, and `REV`.
11. **NOISE & S&H** — White & Paul Kellet Pink Noise + clocked Sample & Hold (normalled to noise) with Slew Limiter.
12. **EXT MIC / IN** — Live microphone/instrument input (`getUserMedia`) with preamp and Envelope Follower (`ENV CV`).

### Timbre, Modulation & Utility
13. **4-CH MIX & RING** — DC-coupled 4-channel Audio/CV Mixer (`MIX OUT`) + 4-quadrant Ring Modulator (`IN 1 × IN 2` → `RING OUT`).
14. **MULTIMODE VCF** — Lowpass / Bandpass / Highpass with logarithmic Cutoff, Resonance (Q), and exponential bipolar `CUTOFF CV` attenuverter (`-100%..+100%`).
15. **DRIVE & FOLDER** — 4× oversampled West-Coast Multi-Stage Wavefolder (`FOLD`), Tube Overdrive (`TUBE`), Diode Fuzz (`FUZZ`), and Series `DUAL` mode with `SYMMETRY` bias + DC blocker, `TONE`, `DRY/WET`, and `FOLD CV`.
16. **DUAL VCA** — Two linear VCAs with Initial Gain bias.
17. **ADSR ENVELOPE** — `ConstantSourceNode`-based ADSR with status LED, manual `TRIG / GATE`, and global Spacebar trigger.
18. **DUAL LFO** — Two independent bipolar LFOs (0.05–30 Hz, 4 waveforms, live bipolar LEDs).
19. **DUAL MATHS** — Dual cycling `RISE / FALL` function generator with End-of-Cycle (`EOC 1/2`) gate outputs and `SUM CV` attenuverter bus.
20. **LOGIC & PAN** — Scheduled-window Boolean Gate Logic (`AND / OR / XOR`) + VC Stereo Auto-Panner.

### Effects & Monitoring
21. **STEREO FX** — Stereo Ping-Pong Delay with warm damping + procedural Stereo Convolver Reverb.
22. **CLOUD SHIMMER** — Modulated stereo cloud diffuser & reverb with latching **`FREEZE`** (`FREEZE CV`).
23. **CHORUS & PHASER** — Juno-60 Stereo BBD Chorus & 6-Stage Allpass Analog Phaser.
24. **SCOPE & MASTER** — Master Volume, brickwall limiter & soft clipper, Clipping LED, VU meter, and 3-mode CRT display (**`WAVE`** oscilloscope, **`FFT`** spectrum analyzer, **`XY`** Stereo Lissajous phase scope).

---

## Built-In Factory Presets

- **Acid Bassline (303)** — 16-step TB-303 pattern with Rests, Ties, Octave Glides, Accents, Tube Drive & Stereo Delay (auto-loaded on `POWER ON`)
- **West-Coast Wavefold** — Sine/Triangle wavefolding swept dynamically by ADSR & LFO
- **Physical Pluck & Maths** — Euclidean plucked Resonator strings, Dual Maths cycling modulation, Auto-Pan, Chorus & Shimmer
- **Dub Chord & Slicer** — Minor-7th Dub Chords through 6-Stage Phaser + Breakbeat Slicer driven by XOR Gate Logic
- **Generative Groovebox** — Autonomous Euclid + Turing Machine + Noise S&H + Analog Drums + Cloud Shimmer
- **MIDI / Keyboard (A–K)** — Immediately playable dual-VCO monosynth via PC keyboard or USB-MIDI
- **Ambient Drone**, **FM Sci-Fi**, **Berlin School Lead**, and **Init / Clear All**

---

## Architecture

| File | Responsibility |
| :--- | :--- |
| `index.html` | Semantic 6U/9U rack shell, toolbar, module catalog, tutorial overlay & modals |
| `style.css` | Anodized Eurorack panels, knobs, jacks, SVG cables & 4 hardware themes |
| `audio-engine.js` | Central `AudioEngine`, master limiter, `GateEventBus`, DSP curves & 16-bit WAV encoder |
| `modules.js` | Core 10 DSP module classes (strictly zero DOM) |
| `modules-ext.js` | Expansion DSP modules (Noise/S&H, Euclid, Turing, Drums, Shimmer, MIDI/CV) |
| `modules-pro.js` | Pro DSP modules (Resonator, Super/Chord, Maths, Chorus/Phaser, Logic/Pan, Sampler, Ext Mic) |
| `cables.js` | `PatchCableManager` (SVG Bézier physics, drag-patching, signal-flow glow & resize sync) |
| `presets.js` | Factory presets, JSON patch serializer/validator & `localStorage` User Preset Store |
| `tutorial.js` | Interactive guided modular synthesis tutorial with jack beacons & auto-patch |
| `app.js` | UI controller, `RotaryKnob`, faceplate renderers, Scene Morph, Undo/Redo & visual loop |

---

## Quick Start

1. Open `index.html` directly in any modern Chromium, Firefox, or Safari browser (or serve via GitHub Pages / local HTTP server).
2. Click **POWER ON** in the top bar — the **Acid Bassline (303)** patch starts playing immediately.
3. Explore presets, drag patch cables between jacks, hold `Shift` for fine knob control, double-click knobs to reset, press `SPACE` for manual gates, or click **? GUIDE** for an interactive walkthrough.
