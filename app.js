'use strict';

/**
 * app.js
 * Main Eurorack Application Controller:
 * - Custom Rotary Potentiometer (RotaryKnob) with vertical drag, Shift fine-tune, dblclick reset, live HUD
 * - Authentic Eurorack Faceplate DOM Renderer for all 9 module types
 * - Dynamic Rack (Add/Remove modules, Drag-and-Drop Reorder with live SVG cable recalculation)
 * - Real-time Zero-Crossing Triggered Oscilloscope Canvas & LED Visual Loop
 * - Power On/Off, Built-in Presets, JSON Export/Import, Cable Opacity & Spacebar Gate Trigger
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});
  const { AudioEngine, PatchCableManager, MODULE_CATALOG, createModule, PRESETS, PatchSerializer, UserPresetStore, PatchTutorialController, DSP } = Eurorack;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const THEMES = [
    { id: 'dark',   label: 'DARK' },
    { id: 'silver', label: 'SILVER' },
    { id: 'buchla', label: 'BUCHLA' },
    { id: 'cyber',  label: 'CYBER' }
  ];

  // ---------------------------------------------------------------------------
  // Floating Knob HUD Helper
  // ---------------------------------------------------------------------------
  const KnobHud = {
    el: null,
    init() {
      this.el = document.getElementById('knob-hud');
    },
    show(anchorEl, label, valueText, fineMode) {
      if (!this.el || !anchorEl) return;
      const r = anchorEl.getBoundingClientRect();
      this.el.style.left = `${r.left + r.width * 0.5}px`;
      this.el.style.top = `${Math.max(38, r.top - 8)}px`;
      this.el.innerHTML = `${label}: <span>${valueText}</span>${fineMode ? '<span class="hud-fine">FEIN</span>' : ''}`;
      this.el.classList.add('is-visible');
      this.el.setAttribute('aria-hidden', 'false');
    },
    hide() {
      if (!this.el) return;
      this.el.classList.remove('is-visible');
      this.el.setAttribute('aria-hidden', 'true');
    }
  };

  // ---------------------------------------------------------------------------
  // Custom Tactile Rotary Potentiometer (RotaryKnob)
  // ---------------------------------------------------------------------------
  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    if (Math.abs(endDeg - startDeg) < 0.5) return '';
    const sweep = endDeg >= startDeg ? 1 : 0;
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  class RotaryKnob {
    constructor(options) {
      this.label = options.label || '';
      this.min = options.min ?? 0;
      this.max = options.max ?? 1;
      this.defaultValue = options.defaultValue ?? options.value ?? this.min;
      this.step = options.step || 0;
      this.curve = options.curve || 'linear'; // 'linear' | 'exp'
      this.bipolar = Boolean(options.bipolar);
      this.size = options.size || 'md'; // 'mini' | 'sm' | 'md' | 'lg'
      this.accentColor = options.accentColor || '#3b8eea';
      this.format = options.format || ((v) => v.toFixed(2));
      this.onChange = options.onChange || (() => {});
      this.showLabel = options.showLabel !== false;
      this.showValue = options.showValue !== false;

      this.value = options.value ?? this.defaultValue;
      this._norm = this._valueToNorm(this.value);
      this._dragging = false;
      this._lastY = 0;

      this.el = this._buildDom();
      this._renderVisual();
    }

    _valueToNorm(val) {
      const clamped = DSP.clamp(val, this.min, this.max);
      if (this.curve === 'exp' && this.min > 0) {
        return DSP.invExpMap(clamped, this.min, this.max);
      }
      return (clamped - this.min) / (this.max - this.min || 1);
    }

    _normToValue(norm) {
      const n = DSP.clamp(norm, 0, 1);
      let val = this.curve === 'exp' && this.min > 0
        ? DSP.expMap(n, this.min, this.max)
        : DSP.lerp(this.min, this.max, n);
      if (this.step > 0) {
        val = Math.round(val / this.step) * this.step;
      }
      return DSP.clamp(val, this.min, this.max);
    }

    _buildDom() {
      const wrap = document.createElement('div');
      wrap.className = `knob-wrap knob-wrap--${this.size}`;

      if (this.showLabel && this.label) {
        const lbl = document.createElement('span');
        lbl.className = 'knob-label';
        lbl.textContent = this.label;
        wrap.appendChild(lbl);
      }

      const ctrl = document.createElement('div');
      ctrl.className = 'knob-control';
      ctrl.title = `${this.label} — Ziehen (Shift = Fein, Doppelklick = Reset)`;

      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 48 48');
      svg.setAttribute('class', 'knob-svg');

      const track = document.createElementNS(SVG_NS, 'path');
      track.setAttribute('class', 'knob-track');
      track.setAttribute('d', describeArc(24, 24, 20, -135, 135));

      const arc = document.createElementNS(SVG_NS, 'path');
      arc.setAttribute('class', 'knob-arc');
      arc.style.stroke = this.accentColor;

      svg.appendChild(track);
      svg.appendChild(arc);

      const cap = document.createElement('div');
      cap.className = 'knob-cap';
      const pointer = document.createElement('div');
      pointer.className = 'knob-pointer';
      cap.appendChild(pointer);

      ctrl.appendChild(svg);
      ctrl.appendChild(cap);
      wrap.appendChild(ctrl);

      let valEl = null;
      if (this.showValue) {
        valEl = document.createElement('span');
        valEl.className = 'knob-value';
        wrap.appendChild(valEl);
      }

      this._ctrlEl = ctrl;
      this._capEl = cap;
      this._arcEl = arc;
      this._valEl = valEl;

      this._bindEvents(wrap, ctrl);
      return wrap;
    }

    _bindEvents(wrap, ctrl) {
      ctrl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this._dragging = true;
        this._lastY = e.clientY;
        ctrl.setPointerCapture(e.pointerId);
        wrap.classList.add('is-dragging');
        ctrl.classList.add('is-dragging');
        KnobHud.show(ctrl, this.label || 'WERT', this.format(this.value), e.shiftKey);
      });

      ctrl.addEventListener('pointermove', (e) => {
        if (!this._dragging) return;
        const dy = this._lastY - e.clientY;
        this._lastY = e.clientY;
        if (dy === 0) return;

        // Vertical drag sensitivity: 150px normal, 750px with Shift fine-tune
        const sensitivity = e.shiftKey ? 750 : 150;
        this._norm = DSP.clamp(this._norm + dy / sensitivity, 0, 1);
        const nextVal = this._normToValue(this._norm);

        if (nextVal !== this.value) {
          this.value = nextVal;
          this._renderVisual();
          this.onChange(this.value);
        }
        KnobHud.show(ctrl, this.label || 'WERT', this.format(this.value), e.shiftKey);
      });

      const endDrag = (e) => {
        if (!this._dragging) return;
        this._dragging = false;
        try {
          ctrl.releasePointerCapture(e.pointerId);
        } catch (_err) {}
        wrap.classList.remove('is-dragging');
        ctrl.classList.remove('is-dragging');
        KnobHud.hide();
      };

      ctrl.addEventListener('pointerup', endDrag);
      ctrl.addEventListener('pointercancel', endDrag);

      // Double-click resets to default value
      ctrl.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.setValue(this.defaultValue, false);
        KnobHud.show(ctrl, this.label || 'RESET', this.format(this.value), false);
        setTimeout(() => {
          if (!this._dragging) KnobHud.hide();
        }, 650);
      });

      // Mouse wheel fine-stepping
      ctrl.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dir = e.deltaY < 0 ? 1 : -1;
        let nextVal;
        if (this.step > 0) {
          nextVal = DSP.clamp(this.value + dir * this.step, this.min, this.max);
          this._norm = this._valueToNorm(nextVal);
        } else {
          const deltaNorm = (e.shiftKey ? 0.005 : 0.025) * dir;
          this._norm = DSP.clamp(this._norm + deltaNorm, 0, 1);
          nextVal = this._normToValue(this._norm);
        }
        if (nextVal !== this.value) {
          this.value = nextVal;
          this._renderVisual();
          this.onChange(this.value);
        }
      }, { passive: false });
    }

    setValue(val, silent = true) {
      const clamped = DSP.clamp(val, this.min, this.max);
      this.value = this.step > 0 ? Math.round(clamped / this.step) * this.step : clamped;
      this._norm = this._valueToNorm(this.value);
      this._renderVisual();
      if (!silent) {
        this.onChange(this.value);
      }
    }

    _renderVisual() {
      // Visual angle mapped strictly from current value (so stepped knobs snap cleanly)
      const displayNorm = this._valueToNorm(this.value);
      const angle = -135 + displayNorm * 270;
      this._capEl.style.transform = `rotate(${angle.toFixed(1)}deg)`;

      if (this.bipolar) {
        const d = describeArc(24, 24, 20, 0, angle);
        this._arcEl.setAttribute('d', d);
        this._arcEl.style.stroke = angle < -1 ? '#29b6f6' : this.accentColor;
      } else {
        const d = describeArc(24, 24, 20, -135, angle);
        this._arcEl.setAttribute('d', d);
      }

      if (this._valEl) {
        this._valEl.textContent = this.format(this.value);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Formatting Helpers for Live Parameter Values
  // ---------------------------------------------------------------------------
  const FMT = {
    pct: (v) => `${Math.round(v * 100)}%`,
    bipolarPct: (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`,
    bpm: (v) => `${Math.round(v)} BPM`,
    semi: (v) => `${v > 0 ? '+' : ''}${Math.round(v)} st`,
    cents: (v) => `${v > 0 ? '+' : ''}${Math.round(v)} ct`,
    note: (v) => DSP.midiToNoteName(v),
    hz: (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${Math.round(v)} Hz`),
    lfoHz: (v) => (v < 1 ? `${v.toFixed(2)} Hz` : `${v.toFixed(1)} Hz`),
    q: (v) => `Q ${v.toFixed(1)}`,
    msOrSec: (v) => (v < 1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`),
    rootNote: (v) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][Math.round(v) % 12]
  };

  // PC Keyboard mapping (1-octave chromatic: A W S E D F T G Y H U J K)
  const PC_KEY_TO_SEMI = {
    KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5,
    KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12
  };

  // ---------------------------------------------------------------------------
  // Custom Horizontal Scene Morph Crossfader (A <-> B)
  // ---------------------------------------------------------------------------
  class MorphFader {
    constructor(onChange) {
      this.value = 0;
      this.onChange = onChange;
      this._dragging = false;

      this.el = document.createElement('div');
      this.el.className = 'morph-fader';
      this.el.title = 'Scene Morph A ↔ B (Ziehen zum stufenlosen Überblenden, Doppelklick = 0%)';

      const track = document.createElement('div');
      track.className = 'morph-fader-track';
      this.thumb = document.createElement('div');
      this.thumb.className = 'morph-fader-thumb';
      track.appendChild(this.thumb);
      this.el.appendChild(track);

      const updateFromClientX = (clientX) => {
        const r = this.el.getBoundingClientRect();
        const pad = 6;
        const t = DSP.clamp((clientX - r.left - pad) / Math.max(1, r.width - pad * 2), 0, 1);
        this.setValue(t, false);
        KnobHud.show(this.el, 'MORPH A↔B', `${Math.round(t * 100)}%`, false);
      };

      this.el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this._dragging = true;
        this.el.setPointerCapture(e.pointerId);
        updateFromClientX(e.clientX);
      });
      this.el.addEventListener('pointermove', (e) => {
        if (!this._dragging) return;
        updateFromClientX(e.clientX);
      });
      const end = (e) => {
        if (!this._dragging) return;
        this._dragging = false;
        try { this.el.releasePointerCapture(e.pointerId); } catch (_err) {}
        KnobHud.hide();
      };
      this.el.addEventListener('pointerup', end);
      this.el.addEventListener('pointercancel', end);
      this.el.addEventListener('dblclick', () => this.setValue(0, false));
    }

    setValue(v, silent = true) {
      this.value = DSP.clamp(v, 0, 1);
      this.thumb.style.left = `${(this.value * 100).toFixed(1)}%`;
      if (!silent) this.onChange(this.value);
    }
  }

  // ---------------------------------------------------------------------------
  // Main Rack Application Controller
  // ---------------------------------------------------------------------------
  class RackApp {
    constructor() {
      this.engine = new AudioEngine();
      this.stageEl = document.getElementById('rack-stage');
      this.svgEl = document.getElementById('cable-overlay');
      this.rowEls = [
        document.getElementById('rack-row-0'),
        document.getElementById('rack-row-1'),
        document.getElementById('rack-row-2')
      ];
      this.tier2El = document.getElementById('rack-tier-2');

      this.cables = new PatchCableManager(this.engine, this.svgEl, this.stageEl);

      /** @type {Map<string, { mod: Object, el: HTMLElement, row: number, ui: Object }>} */
      this.moduleViews = new Map();
      this._idCounters = {};
      this._activePresetId = 'acid_bassline';
      this._hasBootedOnce = false;
      this._drawerTargetRow = 0;
      this._draggedModuleId = null;
      this._spaceDown = false;
      this._heldPcKeys = new Map(); // KeyboardEvent.code -> midiNote
      this._sceneA = null;
      this._sceneB = null;
      this._undoStack = [];
      this._redoStack = [];
      this._suppressHistory = false;
      this._historyTimer = null;
      this._themeIdx = 0;
      this._portActivityCache = new Map();
      this._toastTimer = null;

      KnobHud.init();
      this._initTheme();
      this._initToolbar();
      this._initUserPresetModal();
      this._initModuleDrawer();
      this._initRackDropZones();
      this._initKeyboardSupport();

      // Pre-initialize AudioContext (suspended until Power On gesture) and load Acid Bassline visually
      this.engine.init();
      this._refreshUserPresetDropdown();
      this.loadPreset('acid_bassline', { autoStart: false, silentToast: true });
      this._recordUndoStateNow();

      // Interactive Guided Patch Tutorial
      this.tutorial = PatchTutorialController ? new PatchTutorialController(this) : null;

      // Start visual animation loop (oscilloscope + LEDs + VU + Cable Signal Glow)
      this._visualLoop = this._visualLoop.bind(this);
      requestAnimationFrame(this._visualLoop);
    }

    // -------------------------------------------------------------------------
    // Hardware Rack Themes (Dark / Doepfer Silver / Buchla Gold / Cyber Neon)
    // -------------------------------------------------------------------------
    _initTheme() {
      let saved = 'dark';
      try { saved = global.localStorage.getItem('eurorack_theme_v1') || 'dark'; } catch (_e) {}
      const idx = THEMES.findIndex((t) => t.id === saved);
      this._themeIdx = idx >= 0 ? idx : 0;
      document.body.dataset.theme = THEMES[this._themeIdx].id;
    }

    _cycleTheme() {
      this._themeIdx = (this._themeIdx + 1) % THEMES.length;
      const th = THEMES[this._themeIdx];
      document.body.dataset.theme = th.id;
      if (this.btnTheme) this.btnTheme.textContent = th.label;
      try { global.localStorage.setItem('eurorack_theme_v1', th.id); } catch (_e) {}
      this._showToast(`Rack-Finish: ${th.label}`);
    }

    // -------------------------------------------------------------------------
    // Undo / Redo History & Auto-Save
    // -------------------------------------------------------------------------
    _scheduleHistoryPush() {
      if (this._suppressHistory) return;
      clearTimeout(this._historyTimer);
      this._historyTimer = setTimeout(() => this._recordUndoStateNow(), 220);
    }

    _recordUndoStateNow() {
      if (this._suppressHistory) return;
      const snap = PatchSerializer.exportPatch(this._collectRackState(), 'History');
      const json = JSON.stringify(snap);
      if (this._undoStack.length > 0 && this._undoStack[this._undoStack.length - 1] === json) {
        return;
      }
      this._undoStack.push(json);
      if (this._undoStack.length > 40) this._undoStack.shift();
      this._redoStack = [];
      this._updateUndoButtons();
      if (UserPresetStore) UserPresetStore.saveAutoSession(snap);
    }

    _updateUndoButtons() {
      if (this.btnUndo) this.btnUndo.disabled = this._undoStack.length <= 1;
      if (this.btnRedo) this.btnRedo.disabled = this._redoStack.length === 0;
    }

    undo() {
      if (this._undoStack.length <= 1) return;
      const current = this._undoStack.pop();
      this._redoStack.push(current);
      const prevJson = this._undoStack[this._undoStack.length - 1];
      this._restoreHistorySnapshot(prevJson);
      this._showToast('Rückgängig (Undo)');
    }

    redo() {
      if (this._redoStack.length === 0) return;
      const nextJson = this._redoStack.pop();
      this._undoStack.push(nextJson);
      this._restoreHistorySnapshot(nextJson);
      this._showToast('Wiederhergestellt (Redo)');
    }

    _restoreHistorySnapshot(json) {
      try {
        const parsed = PatchSerializer.validatePatch(JSON.parse(json));
        this._suppressHistory = true;
        this._applyPatchData(parsed, { autoStart: this.engine.isPowered });
        this._suppressHistory = false;
        this._updateUndoButtons();
      } catch (err) {
        this._suppressHistory = false;
        console.error('[Undo/Redo]', err);
      }
    }

    // -------------------------------------------------------------------------
    // Top Toolbar & Controls
    // -------------------------------------------------------------------------
    _initToolbar() {
      this.btnPower = document.getElementById('btn-power');
      this.powerLabel = document.getElementById('power-label');
      this.btnRecord = document.getElementById('btn-record');
      this.recLabel = document.getElementById('rec-label');
      this.btnUndo = document.getElementById('btn-undo');
      this.btnRedo = document.getElementById('btn-redo');
      this.btnSavePreset = document.getElementById('btn-save-preset');
      this.btnDelPreset = document.getElementById('btn-del-preset');
      this.userPresetGroup = document.getElementById('user-preset-group');
      this.btnSignalGlow = document.getElementById('btn-signal-glow');
      this.btnTheme = document.getElementById('btn-theme');
      this.btnGuide = document.getElementById('btn-guide');
      this.btnSceneA = document.getElementById('btn-scene-a');
      this.btnSceneB = document.getElementById('btn-scene-b');
      this.presetSelect = document.getElementById('preset-select');
      this.btnExport = document.getElementById('btn-export');
      this.btnImport = document.getElementById('btn-import');
      this.inputImportFile = document.getElementById('input-import-file');
      this.btnCableToggle = document.getElementById('btn-cable-toggle');
      this.cableToggleText = document.getElementById('cable-toggle-text');
      this.btnClearCables = document.getElementById('btn-clear-cables');
      this.btnToggleDrawer = document.getElementById('btn-toggle-drawer');
      this.drawerEl = document.getElementById('module-drawer');
      this.statusMsgEl = document.getElementById('status-message');
      this.cableCounterEl = document.getElementById('cable-counter');

      this.btnTheme.textContent = THEMES[this._themeIdx].label;
      this.btnTheme.addEventListener('click', () => this._cycleTheme());
      this.btnUndo.addEventListener('click', () => this.undo());
      this.btnRedo.addEventListener('click', () => this.redo());
      this.btnGuide.addEventListener('click', () => {
        if (this.tutorial) this.tutorial.toggle();
      });

      this.btnSignalGlow.addEventListener('click', () => {
        const next = !this.cables.getSignalGlow();
        this.cables.setSignalGlow(next);
        this.btnSignalGlow.classList.toggle('is-active', next);
        this._showToast(next ? 'Kabel-Signalfluss: AN' : 'Kabel-Signalfluss: AUS');
      });

      this.btnDelPreset.addEventListener('click', () => {
        const id = this.presetSelect.value;
        if (!id.startsWith('user_') || !UserPresetStore) return;
        UserPresetStore.remove(id);
        this._refreshUserPresetDropdown();
        this.loadPreset('acid_bassline', { autoStart: this.engine.isPowered, silentToast: true });
        this._showToast('Eigenes Preset gelöscht.');
      });

      // Scene Morph A <-> B controls
      this.morphFader = new MorphFader((t) => this._applySceneMorph(t));
      document.getElementById('scene-morph-slot').appendChild(this.morphFader.el);

      this.btnSceneA.addEventListener('click', () => {
        this._sceneA = this._captureSceneSnapshot();
        this.btnSceneA.classList.add('is-saved');
        this.morphFader.setValue(0, true);
        this._showToast('Scene A gespeichert — drehe Potis & klicke SET B zum Morphen');
      });

      this.btnSceneB.addEventListener('click', () => {
        if (!this._sceneA) {
          this._sceneA = this._captureSceneSnapshot();
          this.btnSceneA.classList.add('is-saved');
        }
        this._sceneB = this._captureSceneSnapshot();
        this.btnSceneB.classList.add('is-saved');
        this.morphFader.setValue(1, true);
        this._showToast('Scene B gespeichert — ziehe Morph-Fader für Echtzeit-Übergang!');
      });

      // Master WAV Recorder button
      this.btnRecord.addEventListener('click', async () => {
        if (!this.engine.isRecording) {
          if (!this.engine.isPowered) {
            await this._handlePowerOn();
          }
          this.engine.startRecording();
          this.btnRecord.classList.add('is-recording');
          this._showToast('Stereo WAV-Aufnahme gestartet...');
        } else {
          const result = this.engine.stopRecording();
          this.btnRecord.classList.remove('is-recording');
          this.recLabel.textContent = 'REC WAV';
          if (result && result.blob) {
            const url = URL.createObjectURL(result.blob);
            const a = document.createElement('a');
            const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            a.href = url;
            a.download = `eurorack-jam-${ts}.wav`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            this._showToast(`WAV exportiert (${result.durationSec.toFixed(1)}s Stereo 16-Bit)`);
          }
        }
      });

      // Cable Opacity custom mini RotaryKnob
      const opacitySlot = document.getElementById('cable-opacity-knob-slot');
      this.opacityKnob = new RotaryKnob({
        label: 'KABEL-SICHTBARKEIT',
        min: 0,
        max: 1,
        value: 0.92,
        defaultValue: 0.92,
        size: 'mini',
        accentColor: '#29b6f6',
        showLabel: false,
        showValue: false,
        format: FMT.pct,
        onChange: (v) => this._setCableOpacity(v)
      });
      opacitySlot.appendChild(this.opacityKnob.el);

      this.btnCableToggle.addEventListener('click', () => {
        const cur = this.cables.getOpacity();
        const next = cur > 0.45 ? 0.16 : cur > 0.05 ? 0.0 : 0.92;
        this.opacityKnob.setValue(next, false);
      });

      // Power On / Off button
      this.btnPower.addEventListener('click', async () => {
        if (!this.engine.isPowered) {
          await this._handlePowerOn();
        } else {
          await this._handlePowerOff();
        }
      });

      // Preset selector (Factory + Saved User Presets + Auto-Save Session)
      this.presetSelect.addEventListener('change', (e) => {
        const id = e.target.value;
        this.btnDelPreset.hidden = !id.startsWith('user_');
        if (id === '__autosave__' && UserPresetStore) {
          const saved = UserPresetStore.loadAutoSession();
          if (saved) {
            this._activePresetId = '__autosave__';
            this._applyPatchData(saved, { autoStart: this.engine.isPowered });
            this._recordUndoStateNow();
            this._showToast('Letzte Auto-Save Session wiederhergestellt');
          }
          return;
        }
        if (id.startsWith('user_') && UserPresetStore) {
          const u = UserPresetStore.getById(id);
          if (u && u.data) {
            this._activePresetId = id;
            const validated = PatchSerializer.validatePatch(u.data);
            this._applyPatchData(validated, { autoStart: this.engine.isPowered });
            this._recordUndoStateNow();
            this._setStatus(`Eigenes Preset: ${u.name}`);
            this._showToast(`Preset geladen: ${u.name}`);
          }
          return;
        }
        if (PRESETS[id]) {
          this.loadPreset(id, { autoStart: this.engine.isPowered });
          this._recordUndoStateNow();
        }
      });

      // Export JSON
      this.btnExport.addEventListener('click', () => this._exportPatchJson());

      // Import JSON
      this.btnImport.addEventListener('click', () => {
        this.inputImportFile.value = '';
        this.inputImportFile.click();
      });

      this.inputImportFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) this._importPatchJson(file);
      });

      // Clear all cables
      this.btnClearCables.addEventListener('click', () => {
        const count = this.engine.getConnections().length;
        this.engine.disconnectAll();
        this._showToast(count > 0 ? `${count} Patchkabel entfernt.` : 'Keine Kabel gesteckt.');
      });

      // Toggle + Module drawer
      this.btnToggleDrawer.addEventListener('click', () => {
        const open = !this.drawerEl.classList.contains('is-open');
        this.drawerEl.classList.toggle('is-open', open);
        this.drawerEl.setAttribute('aria-hidden', String(!open));
        this.btnToggleDrawer.classList.toggle('is-open', open);
        this.btnToggleDrawer.setAttribute('aria-expanded', String(open));
        setTimeout(() => this.cables.updateAllCables(), 250);
      });

      // Keep cable counter live & push undo history on manual patch changes
      this.engine.on('connectionChange', () => {
        this._updateCableCounter();
        this._scheduleHistoryPush();
      });
    }

    _initUserPresetModal() {
      const modal = document.getElementById('save-modal');
      const input = document.getElementById('save-preset-name');
      const close = () => {
        modal.classList.remove('is-open');
        modal.setAttribute('aria-hidden', 'true');
      };
      const open = () => {
        input.value = '';
        modal.classList.add('is-open');
        modal.setAttribute('aria-hidden', 'false');
        setTimeout(() => input.focus(), 40);
      };
      const confirm = () => {
        const name = input.value.trim() || `Mein Patch ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
        const payload = PatchSerializer.exportPatch(this._collectRackState(), name);
        const saved = UserPresetStore.save(name, payload);
        this._refreshUserPresetDropdown(saved.id);
        this._activePresetId = saved.id;
        this.btnDelPreset.hidden = false;
        close();
        this._showToast(`Preset "${saved.name}" dauerhaft gespeichert!`);
      };

      this.btnSavePreset.addEventListener('click', open);
      document.getElementById('save-modal-close').addEventListener('click', close);
      document.getElementById('save-modal-cancel').addEventListener('click', close);
      document.getElementById('save-modal-confirm').addEventListener('click', confirm);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') confirm();
        else if (e.key === 'Escape') close();
      });
    }

    _refreshUserPresetDropdown(selectId = null) {
      if (!this.userPresetGroup || !UserPresetStore) return;
      this.userPresetGroup.innerHTML = '';
      const list = UserPresetStore.list();
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `★ ${item.name}`;
        this.userPresetGroup.appendChild(opt);
      }
      if (UserPresetStore.loadAutoSession()) {
        const opt = document.createElement('option');
        opt.value = '__autosave__';
        opt.textContent = '↺ Letzte Session (Auto-Save)';
        this.userPresetGroup.appendChild(opt);
      }
      if (selectId) {
        this.presetSelect.value = selectId;
      }
    }

    _setCableOpacity(v) {
      this.cables.setOpacity(v);
      const pct = Math.round(v * 100);
      this.cableToggleText.textContent = pct === 0 ? 'AUS' : `${pct}%`;
    }

    async _handlePowerOn() {
      try {
        await this.engine.powerOn();
        this.btnPower.classList.add('is-powered');
        this.btnPower.setAttribute('aria-pressed', 'true');
        this.powerLabel.textContent = 'POWER OFF';

        // On first Power On: guarantee a playable Bassline patch if rack is completely unpatched
        if (!this._hasBootedOnce) {
          this._hasBootedOnce = true;
          if (this.engine.getConnections().length === 0) {
            this.loadPreset('acid_bassline', { autoStart: true, silentToast: true });
          } else {
            const activePreset = PRESETS[this._activePresetId];
            if (!activePreset || activePreset.autoPlay) {
              this._startAllSequencers();
            }
          }
        } else {
          const activePreset = PRESETS[this._activePresetId];
          if (activePreset && activePreset.autoPlay) {
            this._startAllSequencers();
          }
        }

        const pName = PRESETS[this._activePresetId]?.name || 'Custom Patch';
        this._setStatus(`SYSTEM AKTIV — ${pName} läuft`);
        this._showToast(`POWER ON — ${pName} aktiv`);
      } catch (err) {
        console.error(err);
        this._showToast(`Audio-Fehler: ${err.message}`, true);
      }
    }

    async _handlePowerOff() {
      this._stopAllSequencers();
      await this.engine.powerOff();
      this.btnPower.classList.remove('is-powered');
      this.btnPower.setAttribute('aria-pressed', 'false');
      this.powerLabel.textContent = 'POWER ON';
      this._setStatus('Standby — Klicke POWER ON zum Starten');
      this._showToast('POWER OFF — Audio-Engine im Standby');
    }

    _startAllSequencers() {
      let hasMainSeq = false;
      for (const entry of this.moduleViews.values()) {
        if (entry.mod.type === 'sequencer' || entry.mod.type === 'seq16') {
          entry.mod.start();
          hasMainSeq = true;
        }
      }
      // If rack uses Euclidean module as master clock (no SEQ-8/SEQ-16), start its internal clock!
      if (!hasMainSeq) {
        for (const entry of this.moduleViews.values()) {
          if (entry.mod.type === 'euclid') {
            entry.mod.setParam('internalClock', true);
          }
        }
      }
      // Also kick off any cycling DUAL MATHS channels cleanly
      for (const entry of this.moduleViews.values()) {
        if (entry.mod.type === 'maths') {
          if (entry.mod.getParam('cycle1')) entry.mod.triggerChannel(0);
          if (entry.mod.getParam('cycle2')) entry.mod.triggerChannel(1);
        }
      }
    }

    _stopAllSequencers() {
      for (const entry of this.moduleViews.values()) {
        if (entry.mod.type === 'sequencer' || entry.mod.type === 'seq16') {
          entry.mod.stop();
        } else if (entry.mod.type === 'euclid' && entry.mod.getParam('internalClock')) {
          entry.mod.setParam('internalClock', false);
        }
      }
    }

    // -------------------------------------------------------------------------
    // Scene Morphing A <-> B Engine
    // -------------------------------------------------------------------------
    _captureSceneSnapshot() {
      const snap = {};
      for (const [id, entry] of this.moduleViews.entries()) {
        const numeric = {};
        for (const [k, v] of Object.entries(entry.mod.params)) {
          if (typeof v === 'number' && !k.startsWith('step') && k !== 'length') {
            numeric[k] = v;
          }
        }
        snap[id] = numeric;
      }
      return snap;
    }

    _applySceneMorph(t) {
      if (!this._sceneA || !this._sceneB) return;
      for (const [id, entry] of this.moduleViews.entries()) {
        const aParams = this._sceneA[id];
        const bParams = this._sceneB[id];
        if (!aParams || !bParams) continue;

        for (const key of Object.keys(aParams)) {
          if (!(key in bParams)) continue;
          const va = aParams[key];
          const vb = bParams[key];
          if (va === vb) continue;

          const knob = entry.ui.knobs && entry.ui.knobs[key];
          let interp;
          if (knob && knob.curve === 'exp' && va > 0 && vb > 0) {
            interp = va * Math.pow(vb / va, t);
          } else {
            interp = DSP.lerp(va, vb, t);
          }
          if (knob && knob.step > 0) {
            interp = Math.round(interp / knob.step) * knob.step;
          }
          entry.mod.setParam(key, interp);
          if (knob) knob.setValue(interp, true);
        }
      }
    }

    _resetScenes() {
      this._sceneA = null;
      this._sceneB = null;
      if (this.btnSceneA) this.btnSceneA.classList.remove('is-saved');
      if (this.btnSceneB) this.btnSceneB.classList.remove('is-saved');
      if (this.morphFader) this.morphFader.setValue(0, true);
    }

    _syncRow3Visibility() {
      if (!this.tier2El) return;
      const hasRow2Mods = this.rowEls[2] && this.rowEls[2].children.length > 0;
      this.tier2El.classList.toggle('rack-tier--hidden', !hasRow2Mods);
    }

    // -------------------------------------------------------------------------
    // Dynamic Module Shelf Drawer
    // -------------------------------------------------------------------------
    _initModuleDrawer() {
      const list = document.getElementById('module-catalog-list');
      list.innerHTML = '';

      const rowBtns = document.querySelectorAll('[data-target-row]');
      rowBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          this._drawerTargetRow = parseInt(btn.dataset.targetRow, 10);
          rowBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
        });
      });

      for (const spec of Object.values(MODULE_CATALOG)) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'catalog-chip';
        chip.title = spec.description;
        chip.innerHTML = `
          <span class="catalog-chip-name">+ ${spec.shortName}</span>
          <span class="catalog-chip-hp">${spec.hp} HP · ${spec.defaultTitle}</span>
        `;
        chip.addEventListener('click', () => {
          this.addModuleToRack(spec.type, { row: this._drawerTargetRow });
          this._showToast(`Modul "${spec.defaultTitle}" zu Reihe ${this._drawerTargetRow + 1} hinzugefügt`);
        });
        list.appendChild(chip);
      }
    }

    _allocateModuleId(type) {
      let n = (this._idCounters[type] || 0) + 1;
      while (this.moduleViews.has(`${type}-${n}`)) {
        n++;
      }
      this._idCounters[type] = n;
      return `${type}-${n}`;
    }

    // -------------------------------------------------------------------------
    // Rack Lifecycle: Add, Remove, Reorder Modules
    // -------------------------------------------------------------------------
    addModuleToRack(type, options = {}) {
      const spec = MODULE_CATALOG[type];
      if (!spec) return null;

      const id = options.id || this._allocateModuleId(type);
      const countForType = Array.from(this.moduleViews.values()).filter((v) => v.mod.type === type).length + 1;
      const title = options.title || (countForType > 1 ? `${spec.shortName}-${countForType}` : spec.defaultTitle);
      const row = options.row === 2 ? 2 : (options.row === 1 ? 1 : 0);

      const mod = createModule(this.engine, type, id, title);
      if (options.params) {
        mod.deserialize(options.params);
      }

      const { el, ui } = this._renderModuleFaceplate(mod, spec);
      this.rowEls[row].appendChild(el);
      this._syncRow3Visibility();

      this.moduleViews.set(id, { mod, el, row, ui });
      this.cables.scheduleUpdate();
      this._scheduleHistoryPush();
      return mod;
    }

    removeModuleFromRack(moduleId) {
      if (this.moduleViews.size <= 1) {
        this._showToast('Mindestens ein Modul muss im Rack verbleiben.', true);
        return;
      }
      const entry = this.moduleViews.get(moduleId);
      if (!entry) return;

      const title = entry.mod.title;
      // Unregister jack elements before destroying DSP module
      for (const port of entry.mod.ports) {
        this.cables.unregisterJack(port.id);
      }
      entry.mod.destroy();
      entry.el.remove();
      this.moduleViews.delete(moduleId);
      this._syncRow3Visibility();

      this.cables.updateAllCables();
      this._updateCableCounter();
      this._scheduleHistoryPush();
      this._showToast(`Modul "${title}" entfernt`);
    }

    clearRack() {
      this.engine.disconnectAll();
      for (const entry of this.moduleViews.values()) {
        entry.mod.destroy();
      }
      this.moduleViews.clear();
      this.cables.clearAllJackRegistrations();
      this.rowEls.forEach((r) => { if (r) r.innerHTML = ''; });
      this._syncRow3Visibility();
      this._resetScenes();
      this._idCounters = {};
    }

    // -------------------------------------------------------------------------
    // Drag-and-Drop Module Reordering (Inside & Across Rows)
    // -------------------------------------------------------------------------
    _initRackDropZones() {
      this.rowEls.forEach((rowEl, rowIdx) => {
        rowEl.addEventListener('dragover', (e) => {
          if (!this._draggedModuleId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          rowEl.classList.add('is-drop-target');

          const draggedEntry = this.moduleViews.get(this._draggedModuleId);
          if (!draggedEntry) return;

          const afterEl = this._getDragInsertTarget(rowEl, e.clientX, draggedEntry.el);
          if (afterEl == null) {
            if (rowEl.lastElementChild !== draggedEntry.el) {
              rowEl.appendChild(draggedEntry.el);
              draggedEntry.row = rowIdx;
              this.cables.scheduleUpdate();
            }
          } else if (afterEl !== draggedEntry.el && afterEl.previousElementSibling !== draggedEntry.el) {
            rowEl.insertBefore(draggedEntry.el, afterEl);
            draggedEntry.row = rowIdx;
            this.cables.scheduleUpdate();
          }
        });

        rowEl.addEventListener('dragleave', () => {
          rowEl.classList.remove('is-drop-target');
        });

        rowEl.addEventListener('drop', (e) => {
          e.preventDefault();
          rowEl.classList.remove('is-drop-target');
          this.cables.updateAllCables();
        });
      });
    }

    _getDragInsertTarget(rowEl, clientX, draggedEl) {
      const siblings = Array.from(rowEl.querySelectorAll('.eurorack-module')).filter((el) => el !== draggedEl);
      for (const child of siblings) {
        const rect = child.getBoundingClientRect();
        const midX = rect.left + rect.width * 0.5;
        if (clientX < midX) {
          return child;
        }
      }
      return null;
    }

    // -------------------------------------------------------------------------
    // Presets & JSON Import / Export
    // -------------------------------------------------------------------------
    loadPreset(presetId, { autoStart = false, silentToast = false } = {}) {
      const preset = PRESETS[presetId];
      if (!preset) return;
      this._activePresetId = presetId;
      if (this.presetSelect.value !== presetId) {
        this.presetSelect.value = presetId;
      }
      this._applyPatchData(preset, { autoStart });

      if (!silentToast) {
        this._setStatus(`${preset.name} — ${preset.description}`);
        this._showToast(`Preset geladen: ${preset.name}`);
      }
    }

    _applyPatchData(patchData, { autoStart = false } = {}) {
      const prevSup = this._suppressHistory;
      this._suppressHistory = true;
      this.clearRack();

      for (const m of patchData.modules) {
        this.addModuleToRack(m.type, {
          id: m.id,
          title: m.title,
          row: m.row,
          params: m.params
        });
      }

      // Connect all patch cables cleanly after modules & jack DOM are mounted
      for (const cable of patchData.cables || []) {
        this.engine.connect(cable.from, cable.to, { color: cable.color });
      }
      this._suppressHistory = prevSup;

      // Ensure SVG positions settle after layout paint
      requestAnimationFrame(() => {
        this.cables.rebuildAllViews();
        this.cables.updateAllCables();
        this._updateCableCounter();
      });

      if (autoStart && this.engine.isPowered && patchData.autoPlay) {
        this._startAllSequencers();
      }
    }

    _collectRackState() {
      const orderedModules = [];
      this.rowEls.forEach((rowEl, rowIdx) => {
        const els = rowEl.querySelectorAll('.eurorack-module');
        els.forEach((el) => {
          const entry = this.moduleViews.get(el.dataset.moduleId);
          if (entry) {
            const ser = entry.mod.serialize();
            // Do not persist transient 'playing' state as true inside params
            if (ser.type === 'sequencer' || ser.type === 'seq16') {
              ser.params.playing = false;
            }
            orderedModules.push({ ...ser, row: rowIdx });
          }
        });
      });

      const anySeqPlaying = Array.from(this.moduleViews.values()).some(
        (v) => (v.mod.type === 'sequencer' || v.mod.type === 'seq16') && v.mod.getParam('playing')
      );

      return {
        autoPlay: anySeqPlaying,
        modules: orderedModules,
        cables: this.engine.getConnections()
      };
    }

    _exportPatchJson() {
      const state = this._collectRackState();
      const presetName = PRESETS[this._activePresetId]?.name || 'Custom Patch';
      const payload = PatchSerializer.exportPatch(state, presetName);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);

      const safeSlug = presetName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const a = document.createElement('a');
      a.href = url;
      a.download = `eurorack-patch-${safeSlug || 'custom'}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      this._showToast(`Patch exportiert (${state.modules.length} Module, ${state.cables.length} Kabel)`);
    }

    async _importPatchJson(file) {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const validated = PatchSerializer.validatePatch(parsed);
        this._activePresetId = 'custom';
        this._applyPatchData(validated, { autoStart: this.engine.isPowered });
        this._setStatus(`Importierter Patch: ${validated.name}`);
        this._showToast(`Patch "${validated.name}" geladen (${validated.cables.length} Kabel)`);
      } catch (err) {
        console.error('[Import JSON]', err);
        this._showToast(`Import fehlgeschlagen: ${err.message}`, true);
      }
    }

    // -------------------------------------------------------------------------
    // Spacebar Gate + PC Keyboard Piano (A-K, Z/X Octave) Support
    // -------------------------------------------------------------------------
    _initKeyboardSupport() {
      global.addEventListener('keydown', (e) => {
        // Undo / Redo shortcuts (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          const k = e.key.toLowerCase();
          if (k === 'z' && !e.shiftKey) {
            e.preventDefault();
            this.undo();
            return;
          }
          if (k === 'y' || (k === 'z' && e.shiftKey)) {
            e.preventDefault();
            this.redo();
            return;
          }
        }
        if (e.repeat) return;
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;

        if (e.code === 'Space') {
          e.preventDefault();
          this._spaceDown = true;
          this._triggerAllAdsrManual(true);
          return;
        }

        // PC Keyboard Piano routed to any MIDI / KEY CV modules in rack
        const midiMods = this._getMidiCvModules();
        if (midiMods.length === 0) return;

        if (e.code === 'KeyZ' || e.code === 'KeyX') {
          const delta = e.code === 'KeyX' ? 1 : -1;
          for (const entry of midiMods) {
            const nextOct = DSP.clamp((entry.mod.getParam('octave') || 3) + delta, 1, 5);
            entry.mod.setParam('octave', nextOct);
          }
          return;
        }

        if (e.code in PC_KEY_TO_SEMI) {
          e.preventDefault();
          const semi = PC_KEY_TO_SEMI[e.code];
          if (!this.engine.isPowered) {
            this._handlePowerOn();
          }
          const baseOct = midiMods[0].mod.getParam('octave') || 3;
          const midiNote = (baseOct + 1) * 12 + semi;
          this._heldPcKeys.set(e.code, midiNote);
          for (const entry of midiMods) {
            entry.mod.noteOn(midiNote, 0.88);
          }
        }
      });

      global.addEventListener('keyup', (e) => {
        if (e.code === 'Space' && this._spaceDown) {
          e.preventDefault();
          this._spaceDown = false;
          this._triggerAllAdsrManual(false);
          return;
        }

        if (this._heldPcKeys.has(e.code)) {
          const midiNote = this._heldPcKeys.get(e.code);
          this._heldPcKeys.delete(e.code);
          for (const entry of this._getMidiCvModules()) {
            entry.mod.noteOff(midiNote);
          }
        }
      });

      global.addEventListener('blur', () => {
        if (this._spaceDown) {
          this._spaceDown = false;
          this._triggerAllAdsrManual(false);
        }
        if (this._heldPcKeys.size > 0) {
          this._heldPcKeys.clear();
          for (const entry of this._getMidiCvModules()) {
            entry.mod.releaseAllNotes();
          }
        }
      });
    }

    _getMidiCvModules() {
      const list = [];
      for (const entry of this.moduleViews.values()) {
        if (entry.mod.type === 'midi_cv') list.push(entry);
      }
      return list;
    }

    _triggerAllAdsrManual(on) {
      for (const entry of this.moduleViews.values()) {
        if (entry.mod.type === 'adsr') {
          if (on) entry.mod.manualGateOn();
          else entry.mod.manualGateOff();
          if (entry.ui.trigBtn) {
            entry.ui.trigBtn.classList.toggle('is-pressed', on);
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // Module Faceplate DOM Builder (All 9 Eurorack Modules)
    // -------------------------------------------------------------------------
    _renderModuleFaceplate(mod, spec) {
      const panel = document.createElement('section');
      panel.className = `eurorack-module module-type--${mod.type}`;
      panel.dataset.moduleId = mod.id;
      panel.dataset.moduleType = mod.type;
      panel.dataset.hp = String(spec.hp);

      // 4 Metallic Corner Mounting Screws
      panel.innerHTML = `
        <span class="screw screw--tl" aria-hidden="true"></span>
        <span class="screw screw--tr" aria-hidden="true"></span>
        <span class="screw screw--bl" aria-hidden="true"></span>
        <span class="screw screw--br" aria-hidden="true"></span>
      `;

      // Top Header (Draggable handle for dynamic rack reordering)
      const header = document.createElement('div');
      header.className = 'module-header';
      header.title = 'Ziehen zum Neuordnen im Rack';

      const accent = document.createElement('span');
      accent.className = 'module-accent-bar';
      const grip = document.createElement('span');
      grip.className = 'module-grip';
      grip.textContent = '⋮⋮';
      const titleEl = document.createElement('span');
      titleEl.className = 'module-title';
      titleEl.textContent = mod.title;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'module-remove-btn';
      removeBtn.title = `Modul "${mod.title}" entfernen`;
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeModuleFromRack(mod.id);
      });

      header.appendChild(accent);
      header.appendChild(grip);
      header.appendChild(titleEl);
      header.appendChild(removeBtn);

      // Enable drag-and-drop ONLY when initiated from the module header bar
      header.addEventListener('mousedown', () => {
        panel.draggable = true;
      });
      header.addEventListener('mouseup', () => {
        panel.draggable = false;
      });
      panel.addEventListener('dragstart', (e) => {
        if (!panel.draggable) {
          e.preventDefault();
          return;
        }
        this._draggedModuleId = mod.id;
        panel.classList.add('is-dragging-module');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', mod.id);
      });
      panel.addEventListener('dragend', () => {
        panel.draggable = false;
        panel.classList.remove('is-dragging-module');
        this._draggedModuleId = null;
        this.rowEls.forEach((r) => r.classList.remove('is-drop-target'));
        this.cables.updateAllCables();
      });

      panel.appendChild(header);

      const body = document.createElement('div');
      body.className = 'module-body';
      panel.appendChild(body);

      const ui = { knobs: {} };

      // Build module-specific faceplate layout
      switch (mod.type) {
        case 'seq16':     this._buildSeq16Ui(mod, body, ui); break;
        case 'sequencer': this._buildSequencerUi(mod, body, ui); break;
        case 'vco':       this._buildVcoUi(mod, body, ui); break;
        case 'mixer':     this._buildMixerUi(mod, body, ui); break;
        case 'adsr':      this._buildAdsrUi(mod, body, ui); break;
        case 'lfo':       this._buildLfoUi(mod, body, ui); break;
        case 'vcf':       this._buildVcfUi(mod, body, ui); break;
        case 'folder':    this._buildFolderUi(mod, body, ui); break;
        case 'vca':       this._buildVcaUi(mod, body, ui); break;
        case 'fx':        this._buildFxUi(mod, body, ui); break;
        case 'master':    this._buildMasterUi(mod, body, ui); break;
        case 'noise_sh':  this._buildNoiseShUi(mod, body, ui); break;
        case 'euclid':    this._buildEuclidUi(mod, body, ui); break;
        case 'turing':    this._buildTuringUi(mod, body, ui); break;
        case 'drum':      this._buildDrumUi(mod, body, ui); break;
        case 'shimmer':   this._buildShimmerUi(mod, body, ui); break;
        case 'midi_cv':   this._buildMidiCvUi(mod, body, ui); break;
        case 'resonator': this._buildResonatorUi(mod, body, ui); break;
        case 'chord_vco': this._buildChordVcoUi(mod, body, ui); break;
        case 'maths':     this._buildMathsUi(mod, body, ui); break;
        case 'chorus':    this._buildChorusUi(mod, body, ui); break;
        case 'logic_pan': this._buildLogicPanUi(mod, body, ui); break;
        case 'sampler':   this._buildSamplerUi(mod, body, ui); break;
        case 'ext_in':    this._buildExtMicUi(mod, body, ui); break;
      }

      // Bottom Recessed Patch Bay (Color-Coded 3.5mm Jacks)
      const patchBay = document.createElement('div');
      let bayClass = 'patch-bay';
      if (mod.ports.length >= 7 && spec.hp < 24) bayClass = 'patch-bay patch-bay--grid4';
      else if (mod.ports.length >= 5 && spec.hp < 24) bayClass = 'patch-bay patch-bay--grid3';
      patchBay.className = bayClass;
      for (const port of mod.ports) {
        patchBay.appendChild(this._createJackElement(port));
      }
      panel.appendChild(patchBay);

      return { el: panel, ui };
    }

    _createJackElement(port) {
      const item = document.createElement('div');
      item.className = 'jack-item';

      const socket = document.createElement('div');
      const socketTypeClass = port.signalType === 'gate'
        ? 'jack-socket--gate'
        : (port.direction === 'out' ? 'jack-socket--out-audio' : 'jack-socket--in-audio');
      socket.className = `jack-socket ${socketTypeClass}`;
      socket.title = `${port.label} (${port.direction === 'out' ? 'Ausgang' : 'Eingang'} · ${port.signalType === 'gate' ? 'Gate/Trig' : 'Audio/CV'}) — Ziehen zum Patchen, Rechtsklick zum Trennen`;

      const hole = document.createElement('div');
      hole.className = 'jack-hole';
      socket.appendChild(hole);

      const lbl = document.createElement('span');
      const lblClass = port.signalType === 'gate'
        ? (port.direction === 'out' ? 'jack-label--out-gate' : 'jack-label--in-gate')
        : (port.direction === 'out' ? 'jack-label--out-audio' : 'jack-label--in-audio');
      lbl.className = `jack-label ${lblClass}`;
      lbl.textContent = port.label;

      item.appendChild(socket);
      item.appendChild(lbl);

      this.cables.registerJack(port.id, socket);
      return item;
    }

    _createSegmentedSwitch(options, currentVal, onSelect) {
      const group = document.createElement('div');
      group.className = 'seg-group';
      const btns = [];

      for (const opt of options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `seg-btn ${opt.value === currentVal ? 'is-active' : ''}`;
        b.textContent = opt.label;
        b.title = opt.title || opt.label;
        b.addEventListener('click', () => {
          btns.forEach((btn) => btn.classList.toggle('is-active', btn === b));
          onSelect(opt.value);
        });
        btns.push(b);
        group.appendChild(b);
      }

      return {
        el: group,
        setValue(val) {
          btns.forEach((b, i) => b.classList.toggle('is-active', options[i].value === val));
        }
      };
    }

    _makeKnob(ui, paramKey, options) {
      const origOnChange = options.onChange || (() => {});
      const k = new RotaryKnob({
        ...options,
        onChange: (v) => {
          origOnChange(v);
          this._scheduleHistoryPush();
        }
      });
      if (ui && ui.knobs && paramKey) {
        ui.knobs[paramKey] = k;
      }
      return k;
    }

    // -------------------------------------------------------------------------
    // 1B. 16-Step Sequencer Faceplate (REST / TIE / GLIDE / ACCENT + Pattern Ops)
    // -------------------------------------------------------------------------
    _buildSeq16Ui(mod, body, ui) {
      const topBar = document.createElement('div');
      topBar.className = 'seq16-top-bar';

      const transport = document.createElement('div');
      transport.className = 'seq16-transport';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = `panel-btn panel-btn--play ${mod.getParam('playing') ? 'is-playing' : ''}`;
      const gateLed = document.createElement('span');
      gateLed.className = 'led led--gate';
      const playText = document.createElement('span');
      playText.textContent = mod.getParam('playing') ? 'STOP' : 'PLAY';
      const glideLed = document.createElement('span');
      glideLed.className = 'led led--glide';
      glideLed.title = 'Glide / Slide aktiv';
      playBtn.appendChild(gateLed);
      playBtn.appendChild(playText);
      playBtn.appendChild(glideLed);

      playBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) {
          await this._handlePowerOn();
          mod.start();
        } else {
          mod.togglePlay();
        }
      });

      const divSwitch = this._createSegmentedSwitch(
        [
          { value: '1/4', label: '1/4' },
          { value: '1/8', label: '1/8' },
          { value: '1/16', label: '1/16' }
        ],
        mod.getParam('division'),
        (v) => mod.setParam('division', v)
      );

      // Pattern Ops: RND / MUT / Shift Left / Shift Right
      const opsRow = document.createElement('div');
      opsRow.className = 'seq16-ops-row';
      const ops = [
        { label: 'RND', title: 'Neues 16-Step Acid-Pattern zufällig erzeugen', fn: () => mod.randomizePattern() },
        { label: 'MUT', title: '2–3 Steps musikalisch mutieren', fn: () => mod.mutatePattern() },
        { label: '◀',   title: 'Pattern 1 Step nach links schieben', fn: () => mod.shiftPattern(-1) },
        { label: '▶',   title: 'Pattern 1 Step nach rechts schieben', fn: () => mod.shiftPattern(1) }
      ];
      for (const op of ops) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'seq16-op-btn';
        b.textContent = op.label;
        b.title = op.title;
        b.addEventListener('click', op.fn);
        opsRow.appendChild(b);
      }

      transport.appendChild(playBtn);
      transport.appendChild(divSwitch.el);
      transport.appendChild(opsRow);

      const knobsBar = document.createElement('div');
      knobsBar.className = 'seq16-top-knobs';

      const bpmKnob = this._makeKnob(ui, 'bpm', {
        label: 'BPM',
        min: 40,
        max: 240,
        step: 1,
        value: mod.getParam('bpm'),
        defaultValue: 134,
        size: 'sm',
        accentColor: '#29b6f6',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('bpm', v)
      });

      const gateKnob = this._makeKnob(ui, 'gateLength', {
        label: 'GATE',
        min: 0.1,
        max: 0.95,
        value: mod.getParam('gateLength'),
        defaultValue: 0.52,
        size: 'sm',
        accentColor: '#ffca28',
        format: FMT.pct,
        onChange: (v) => mod.setParam('gateLength', v)
      });

      const glideKnob = this._makeKnob(ui, 'glideTime', {
        label: 'GLIDE',
        min: 0.015,
        max: 0.45,
        curve: 'exp',
        value: mod.getParam('glideTime'),
        defaultValue: 0.085,
        size: 'sm',
        accentColor: '#d07aff',
        format: FMT.msOrSec,
        onChange: (v) => mod.setParam('glideTime', v)
      });

      const lenKnob = this._makeKnob(ui, 'length', {
        label: 'STEPS',
        min: 1,
        max: 16,
        step: 1,
        value: mod.getParam('length'),
        defaultValue: 16,
        size: 'sm',
        accentColor: '#38f8b0',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('length', v)
      });

      knobsBar.appendChild(bpmKnob.el);
      knobsBar.appendChild(gateKnob.el);
      knobsBar.appendChild(glideKnob.el);
      knobsBar.appendChild(lenKnob.el);

      topBar.appendChild(transport);
      topBar.appendChild(knobsBar);
      body.appendChild(topBar);

      // 16-Step Matrix (2 rows x 8 columns) with Pitch Knob + R / T / G / A micro-buttons
      const grid = document.createElement('div');
      grid.className = 'seq16-steps-grid';
      ui.stepCells = [];
      ui.stepLeds = [];
      ui.restBtns = [];
      ui.tieBtns = [];
      ui.glideBtns = [];
      ui.accentBtns = [];

      const syncStepClasses = (idx) => {
        const isRest = Boolean(mod.getParam(`rest${idx}`));
        const isTie = !isRest && Boolean(mod.getParam(`tie${idx}`));
        const isGlide = !isRest && Boolean(mod.getParam(`glide${idx}`));
        const isAccent = !isRest && Boolean(mod.getParam(`accent${idx}`));
        const cell = ui.stepCells[idx];
        cell.classList.toggle('is-rest', isRest);
        cell.classList.toggle('is-tie', isTie);
        cell.classList.toggle('is-glide', isGlide);
        cell.classList.toggle('is-accent', isAccent);
        ui.restBtns[idx].classList.toggle('is-active', isRest);
        ui.tieBtns[idx].classList.toggle('is-active', isTie);
        ui.glideBtns[idx].classList.toggle('is-active', isGlide);
        ui.accentBtns[idx].classList.toggle('is-active', isAccent);
      };

      for (let i = 0; i < 16; i++) {
        const cell = document.createElement('div');
        cell.className = `seq16-step-cell ${i % 4 === 0 ? 'is-beat-down' : ''}`;
        cell.dataset.stepIndex = String(i);

        const tieBridge = document.createElement('span');
        tieBridge.className = 'seq16-tie-bridge';
        tieBridge.setAttribute('aria-hidden', 'true');
        cell.appendChild(tieBridge);

        const head = document.createElement('div');
        head.className = 'seq16-step-head';
        const led = document.createElement('span');
        led.className = 'led led--step';
        const num = document.createElement('span');
        num.className = 'seq16-step-num';
        num.textContent = String(i + 1).padStart(2, '0');
        head.appendChild(led);
        head.appendChild(num);

        const pitchKnob = this._makeKnob(ui, `step${i}`, {
          label: `STEP ${i + 1}`,
          min: 24,
          max: 72,
          step: 1,
          value: mod.getParam(`step${i}`),
          defaultValue: 36,
          size: 'xs',
          accentColor: '#29b6f6',
          showLabel: false,
          format: FMT.note,
          onChange: (v) => mod.setParam(`step${i}`, v)
        });

        // Micro-button strip: [R] Rest, [T] Tie, [G] Glide, [A] Accent
        const flags = document.createElement('div');
        flags.className = 'seq16-flags';

        const restBtn = document.createElement('button');
        restBtn.type = 'button';
        restBtn.className = 'seq16-flag-btn flag-btn--rest';
        restBtn.textContent = 'R';
        restBtn.title = `Step ${i + 1}: REST (Pause — kein Gate)`;
        restBtn.addEventListener('click', () => mod.setParam(`rest${i}`, !mod.getParam(`rest${i}`)));

        const tieBtn = document.createElement('button');
        tieBtn.type = 'button';
        tieBtn.className = 'seq16-flag-btn flag-btn--tie';
        tieBtn.textContent = 'T';
        tieBtn.title = `Step ${i + 1}: TIE (Legato vom vorherigen Step halten ohne Retrigger)`;
        tieBtn.addEventListener('click', () => mod.setParam(`tie${i}`, !mod.getParam(`tie${i}`)));

        const glideBtn = document.createElement('button');
        glideBtn.type = 'button';
        glideBtn.className = 'seq16-flag-btn flag-btn--glide';
        glideBtn.textContent = 'G';
        glideBtn.title = `Step ${i + 1}: GLIDE (Portamento-Slide auf diese Tonhöhe)`;
        glideBtn.addEventListener('click', () => mod.setParam(`glide${i}`, !mod.getParam(`glide${i}`)));

        const accentBtn = document.createElement('button');
        accentBtn.type = 'button';
        accentBtn.className = 'seq16-flag-btn flag-btn--accent';
        accentBtn.textContent = 'A';
        accentBtn.title = `Step ${i + 1}: ACCENT (303-Accent CV-Impuls an ACCENT CV OUT)`;
        accentBtn.addEventListener('click', () => mod.setParam(`accent${i}`, !mod.getParam(`accent${i}`)));

        flags.appendChild(restBtn);
        flags.appendChild(tieBtn);
        flags.appendChild(glideBtn);
        flags.appendChild(accentBtn);

        cell.appendChild(head);
        cell.appendChild(pitchKnob.el);
        cell.appendChild(flags);
        grid.appendChild(cell);

        ui.stepCells.push(cell);
        ui.stepLeds.push(led);
        ui.restBtns.push(restBtn);
        ui.tieBtns.push(tieBtn);
        ui.glideBtns.push(glideBtn);
        ui.accentBtns.push(accentBtn);

        syncStepClasses(i);
      }

      body.appendChild(grid);

      ui.playBtn = playBtn;
      ui.playText = playText;
      ui.gateLed = gateLed;
      ui.glideLed = glideLed;

      mod.onParamChange((k, v) => {
        if (k === 'playing') {
          playBtn.classList.toggle('is-playing', Boolean(v));
          playText.textContent = v ? 'STOP' : 'PLAY';
        } else if (/^(rest|tie|glide|accent)(\d+)$/.test(k)) {
          const idx = parseInt(k.replace(/^\D+/, ''), 10);
          syncStepClasses(idx);
        } else if (/^step(\d+)$/.test(k) && ui.knobs[k]) {
          ui.knobs[k].setValue(v, true);
        }
      });
    }

    // -------------------------------------------------------------------------
    // 1. Sequencer Faceplate (8-Step)
    // -------------------------------------------------------------------------
    _buildSequencerUi(mod, body, ui) {
      const topBar = document.createElement('div');
      topBar.className = 'seq-top-bar';

      const transport = document.createElement('div');
      transport.className = 'seq-transport';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'panel-btn panel-btn--play';
      const gateLed = document.createElement('span');
      gateLed.className = 'led led--gate';
      const playText = document.createElement('span');
      playText.textContent = mod.getParam('playing') ? 'STOP' : 'PLAY';
      playBtn.appendChild(gateLed);
      playBtn.appendChild(playText);
      playBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) {
          await this._handlePowerOn();
          mod.start();
        } else {
          mod.togglePlay();
        }
      });

      const divSwitch = this._createSegmentedSwitch(
        [
          { value: '1/4', label: '1/4' },
          { value: '1/8', label: '1/8' },
          { value: '1/16', label: '1/16' }
        ],
        mod.getParam('division'),
        (v) => mod.setParam('division', v)
      );

      transport.appendChild(playBtn);
      transport.appendChild(divSwitch.el);

      const bpmKnob = new RotaryKnob({
        label: 'BPM',
        min: 40,
        max: 240,
        step: 1,
        value: mod.getParam('bpm'),
        defaultValue: 126,
        size: 'md',
        accentColor: '#29b6f6',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('bpm', v)
      });

      const gateKnob = new RotaryKnob({
        label: 'GATE LEN',
        min: 0.1,
        max: 0.95,
        value: mod.getParam('gateLength'),
        defaultValue: 0.55,
        size: 'md',
        accentColor: '#ffca28',
        format: FMT.pct,
        onChange: (v) => mod.setParam('gateLength', v)
      });

      topBar.appendChild(transport);
      topBar.appendChild(bpmKnob.el);
      topBar.appendChild(gateKnob.el);
      body.appendChild(topBar);

      // 8-Step Pitch & Gate Grid (2 rows x 4)
      const grid = document.createElement('div');
      grid.className = 'seq-steps-grid';
      ui.stepCells = [];
      ui.stepLeds = [];

      for (let i = 0; i < 8; i++) {
        const cell = document.createElement('div');
        cell.className = `seq-step-cell ${mod.getParam(`active${i}`) ? '' : 'is-muted'}`;

        const top = document.createElement('div');
        top.className = 'seq-step-top';
        top.title = `Step ${i + 1}: Klicken für Gate Ein/Aus (Pause)`;

        const led = document.createElement('span');
        led.className = `led led--step ${mod.getParam(`active${i}`) ? '' : 'is-muted'}`;
        const num = document.createElement('span');
        num.className = 'seq-step-num';
        num.textContent = `S${i + 1}`;
        top.appendChild(led);
        top.appendChild(num);

        top.addEventListener('click', () => {
          const next = !mod.getParam(`active${i}`);
          mod.setParam(`active${i}`, next);
          cell.classList.toggle('is-muted', !next);
          led.classList.toggle('is-muted', !next);
        });

        const pitchKnob = new RotaryKnob({
          label: `STEP ${i + 1}`,
          min: 24,
          max: 72,
          step: 1,
          value: mod.getParam(`step${i}`),
          defaultValue: 36,
          size: 'sm',
          accentColor: '#29b6f6',
          showLabel: false,
          format: FMT.note,
          onChange: (v) => mod.setParam(`step${i}`, v)
        });

        cell.appendChild(top);
        cell.appendChild(pitchKnob.el);
        grid.appendChild(cell);

        ui.stepCells.push(cell);
        ui.stepLeds.push(led);
        ui.knobs[`step${i}`] = pitchKnob;
      }

      body.appendChild(grid);

      ui.playBtn = playBtn;
      ui.playText = playText;
      ui.gateLed = gateLed;

      mod.onParamChange((k, v) => {
        if (k === 'playing') {
          playBtn.classList.toggle('is-playing', Boolean(v));
          playText.textContent = v ? 'STOP' : 'PLAY';
        }
      });
    }

    // -------------------------------------------------------------------------
    // 2. VCO Faceplate
    // -------------------------------------------------------------------------
    _buildVcoUi(mod, body, ui) {
      const waveSwitch = this._createSegmentedSwitch(
        [
          { value: 'sawtooth', label: 'SAW', title: 'Sawtooth' },
          { value: 'square',   label: 'SQR', title: 'Square / Pulse' },
          { value: 'triangle', label: 'TRI', title: 'Triangle' },
          { value: 'sine',     label: 'SIN', title: 'Sine' }
        ],
        mod.getParam('waveform'),
        (v) => mod.setParam('waveform', v)
      );
      body.appendChild(waveSwitch.el);

      const tuneRow = document.createElement('div');
      tuneRow.className = 'knob-row';

      const coarseKnob = this._makeKnob(ui, 'coarse', {
        label: 'COARSE',
        min: -24,
        max: 24,
        step: 1,
        bipolar: true,
        value: mod.getParam('coarse'),
        defaultValue: 0,
        size: 'md',
        accentColor: '#e5484d',
        format: FMT.semi,
        onChange: (v) => mod.setParam('coarse', v)
      });

      const fineKnob = this._makeKnob(ui, 'fine', {
        label: 'FINE',
        min: -100,
        max: 100,
        step: 1,
        bipolar: true,
        value: mod.getParam('fine'),
        defaultValue: 0,
        size: 'md',
        accentColor: '#e5484d',
        format: FMT.cents,
        onChange: (v) => mod.setParam('fine', v)
      });

      tuneRow.appendChild(coarseKnob.el);
      tuneRow.appendChild(fineKnob.el);
      body.appendChild(tuneRow);

      const modSub = document.createElement('div');
      modSub.className = 'module-subpanel';

      const modSwitch = this._createSegmentedSwitch(
        [
          { value: 'fm',  label: 'LIN FM', title: 'Audio-Rate Linear FM' },
          { value: 'pwm', label: 'PWM',    title: 'Analog Pulse Width Modulation (Square)' }
        ],
        mod.getParam('modMode'),
        (v) => mod.setParam('modMode', v)
      );

      const fmKnob = this._makeKnob(ui, 'fmAmount', {
        label: 'FM / CV DEPTH',
        min: 0,
        max: 1,
        value: mod.getParam('fmAmount'),
        defaultValue: 0,
        size: 'md',
        accentColor: '#ff7043',
        format: FMT.pct,
        onChange: (v) => mod.setParam('fmAmount', v)
      });

      modSub.appendChild(modSwitch.el);
      modSub.appendChild(fmKnob.el);
      body.appendChild(modSub);

      mod.onParamChange((k, v) => {
        if (k === 'waveform') waveSwitch.setValue(v);
        if (k === 'modMode') modSwitch.setValue(v);
      });
    }

    // -------------------------------------------------------------------------
    // 3. 4-Channel Mixer & Ring Modulator Faceplate
    // -------------------------------------------------------------------------
    _buildMixerUi(mod, body, ui) {
      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';

      const labels = ['CH 1 (X)', 'CH 2 (Y)', 'CH 3', 'CH 4'];
      const defaults = [0.75, 0.65, 0.5, 0.5];

      for (let i = 0; i < 4; i++) {
        const key = `ch${i + 1}`;
        const k = this._makeKnob(ui, key, {
          label: labels[i],
          min: 0,
          max: 1,
          value: mod.getParam(key),
          defaultValue: defaults[i],
          size: 'md',
          accentColor: i < 2 ? '#ff9800' : '#ffb74d',
          format: FMT.pct,
          onChange: (v) => mod.setParam(key, v)
        });
        grid.appendChild(k.el);
      }

      body.appendChild(grid);

      const ringBadge = document.createElement('div');
      ringBadge.className = 'module-subpanel';
      ringBadge.innerHTML = `<span class="subpanel-label" style="text-align:center;">RING MOD: IN 1 × IN 2</span>`;
      body.appendChild(ringBadge);
    }

    // -------------------------------------------------------------------------
    // 4. ADSR Envelope Generator Faceplate
    // -------------------------------------------------------------------------
    _buildAdsrUi(mod, body, ui) {
      const trigBtn = document.createElement('button');
      trigBtn.type = 'button';
      trigBtn.className = 'panel-btn';
      trigBtn.title = 'Gedrückt halten für manuelles Gate (oder Leertaste)';

      const statusLed = document.createElement('span');
      statusLed.className = 'led';
      const txt = document.createElement('span');
      txt.textContent = 'TRIG / GATE';
      trigBtn.appendChild(statusLed);
      trigBtn.appendChild(txt);

      trigBtn.addEventListener('pointerdown', async (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        if (!this.engine.isPowered) {
          await this._handlePowerOn();
        }
        trigBtn.classList.add('is-pressed');
        mod.manualGateOn();
      });

      const releaseManual = () => {
        trigBtn.classList.remove('is-pressed');
        mod.manualGateOff();
      };
      trigBtn.addEventListener('pointerup', releaseManual);
      trigBtn.addEventListener('pointerleave', releaseManual);
      trigBtn.addEventListener('pointercancel', releaseManual);

      body.appendChild(trigBtn);

      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';

      const specs = [
        { key: 'attack',  label: 'ATTACK',  min: 0.002, max: 3.0, def: 0.015, curve: 'exp', fmt: FMT.msOrSec },
        { key: 'decay',   label: 'DECAY',   min: 0.005, max: 3.0, def: 0.22,  curve: 'exp', fmt: FMT.msOrSec },
        { key: 'sustain', label: 'SUSTAIN', min: 0.0,   max: 1.0, def: 0.45,  curve: 'linear', fmt: FMT.pct },
        { key: 'release', label: 'RELEASE', min: 0.005, max: 4.0, def: 0.28,  curve: 'exp', fmt: FMT.msOrSec }
      ];

      for (const s of specs) {
        const k = this._makeKnob(ui, s.key, {
          label: s.label,
          min: s.min,
          max: s.max,
          value: mod.getParam(s.key),
          defaultValue: s.def,
          curve: s.curve,
          size: 'md',
          accentColor: '#ffca28',
          format: s.fmt,
          onChange: (v) => mod.setParam(s.key, v)
        });
        grid.appendChild(k.el);
      }

      body.appendChild(grid);

      ui.envLed = statusLed;
      ui.trigBtn = trigBtn;
    }

    // -------------------------------------------------------------------------
    // 5. Dual LFO Faceplate
    // -------------------------------------------------------------------------
    _buildLfoUi(mod, body, ui) {
      ui.lfoLeds = {};

      const buildChannel = (ch, title) => {
        const sub = document.createElement('div');
        sub.className = 'module-subpanel';

        const head = document.createElement('div');
        head.className = 'subpanel-head';
        const lbl = document.createElement('span');
        lbl.className = 'subpanel-label';
        lbl.textContent = title;
        const led = document.createElement('span');
        led.className = 'led';
        head.appendChild(lbl);
        head.appendChild(led);
        sub.appendChild(head);

        const waveSw = this._createSegmentedSwitch(
          [
            { value: 'sine',     label: 'SIN' },
            { value: 'triangle', label: 'TRI' },
            { value: 'sawtooth', label: 'SAW' },
            { value: 'square',   label: 'SQR' }
          ],
          mod.getParam(`wave${ch}`),
          (v) => mod.setParam(`wave${ch}`, v)
        );
        sub.appendChild(waveSw.el);

        const row = document.createElement('div');
        row.className = 'knob-row';

        const rateK = this._makeKnob(ui, `rate${ch}`, {
          label: 'RATE',
          min: 0.05,
          max: 30,
          curve: 'exp',
          value: mod.getParam(`rate${ch}`),
          defaultValue: ch === 'A' ? 1.2 : 0.28,
          size: 'sm',
          accentColor: '#66bb6a',
          format: FMT.lfoHz,
          onChange: (v) => mod.setParam(`rate${ch}`, v)
        });

        const depthK = this._makeKnob(ui, `depth${ch}`, {
          label: 'DEPTH',
          min: 0,
          max: 1,
          value: mod.getParam(`depth${ch}`),
          defaultValue: 0.5,
          size: 'sm',
          accentColor: '#66bb6a',
          format: FMT.pct,
          onChange: (v) => mod.setParam(`depth${ch}`, v)
        });

        row.appendChild(rateK.el);
        row.appendChild(depthK.el);
        sub.appendChild(row);

        ui.lfoLeds[ch] = led;
        return sub;
      };

      body.appendChild(buildChannel('A', 'LFO 1'));
      body.appendChild(buildChannel('B', 'LFO 2'));
    }

    // -------------------------------------------------------------------------
    // 6. Multimode VCF Faceplate
    // -------------------------------------------------------------------------
    _buildVcfUi(mod, body, ui) {
      const modeSwitch = this._createSegmentedSwitch(
        [
          { value: 'lowpass',  label: 'LP', title: 'Lowpass 12dB' },
          { value: 'bandpass', label: 'BP', title: 'Bandpass' },
          { value: 'highpass', label: 'HP', title: 'Highpass' }
        ],
        mod.getParam('mode'),
        (v) => mod.setParam('mode', v)
      );
      body.appendChild(modeSwitch.el);

      const cutoffKnob = this._makeKnob(ui, 'cutoff', {
        label: 'CUTOFF FREQ',
        min: 25,
        max: 18000,
        curve: 'exp',
        value: mod.getParam('cutoff'),
        defaultValue: 850,
        size: 'lg',
        accentColor: '#b36bff',
        format: FMT.hz,
        onChange: (v) => mod.setParam('cutoff', v)
      });
      body.appendChild(cutoffKnob.el);

      const row = document.createElement('div');
      row.className = 'knob-row';

      const resoKnob = this._makeKnob(ui, 'resonance', {
        label: 'RESO (Q)',
        min: 0.5,
        max: 22,
        curve: 'exp',
        value: mod.getParam('resonance'),
        defaultValue: 4.5,
        size: 'md',
        accentColor: '#d08cff',
        format: FMT.q,
        onChange: (v) => mod.setParam('resonance', v)
      });

      const cvKnob = this._makeKnob(ui, 'cvAmount', {
        label: 'CV ATTEN',
        min: -1,
        max: 1,
        bipolar: true,
        value: mod.getParam('cvAmount'),
        defaultValue: 0,
        size: 'md',
        accentColor: '#ffca28',
        format: FMT.bipolarPct,
        onChange: (v) => mod.setParam('cvAmount', v)
      });

      row.appendChild(resoKnob.el);
      row.appendChild(cvKnob.el);
      body.appendChild(row);
    }

    // -------------------------------------------------------------------------
    // 6B. Distortion & Wavefolder Faceplate (FOLD / TUBE / FUZZ / DUAL + CV)
    // -------------------------------------------------------------------------
    _buildFolderUi(mod, body, ui) {
      const modeSwitch = this._createSegmentedSwitch(
        [
          { value: 'fold', label: 'FOLD', title: 'West-Coast Multi-Stage Wavefolder' },
          { value: 'tube', label: 'TUBE', title: 'Warm Analog Tube / Tape Overdrive' },
          { value: 'fuzz', label: 'FUZZ', title: 'Silicon Diode Hard-Clip Fuzz' },
          { value: 'dual', label: 'DUAL', title: 'Series Wavefolder -> Tube Overdrive' }
        ],
        mod.getParam('mode'),
        (v) => mod.setParam('mode', v)
      );
      body.appendChild(modeSwitch.el);

      // Live Fold / Saturation Activity Meter Bar
      const meterStrip = document.createElement('div');
      meterStrip.className = 'folder-meter-strip';
      const meterLbl = document.createElement('span');
      meterLbl.className = 'subpanel-label';
      meterLbl.textContent = 'FOLD/SAT';
      const barTrack = document.createElement('div');
      barTrack.className = 'folder-bar-track';
      const barFill = document.createElement('div');
      barFill.className = 'folder-bar-fill';
      barTrack.appendChild(barFill);
      const satLed = document.createElement('span');
      satLed.className = 'led';
      meterStrip.appendChild(meterLbl);
      meterStrip.appendChild(barTrack);
      meterStrip.appendChild(satLed);
      body.appendChild(meterStrip);

      // Primary Drive/Fold + Dry/Wet row
      const mainRow = document.createElement('div');
      mainRow.className = 'knob-row';

      const driveKnob = this._makeKnob(ui, 'drive', {
        label: 'DRIVE/FOLD',
        min: 0,
        max: 1,
        value: mod.getParam('drive'),
        defaultValue: 0.45,
        size: 'md',
        accentColor: '#ff5e3a',
        format: FMT.pct,
        onChange: (v) => mod.setParam('drive', v)
      });

      const mixKnob = this._makeKnob(ui, 'dryWet', {
        label: 'DRY / WET',
        min: 0,
        max: 1,
        value: mod.getParam('dryWet'),
        defaultValue: 0.85,
        size: 'md',
        accentColor: '#26c6da',
        format: FMT.pct,
        onChange: (v) => mod.setParam('dryWet', v)
      });

      mainRow.appendChild(driveKnob.el);
      mainRow.appendChild(mixKnob.el);
      body.appendChild(mainRow);

      // Secondary Sculpt & CV row: SYMMETRY, TONE, FOLD CV ATTEN
      const sculptSub = document.createElement('div');
      sculptSub.className = 'module-subpanel';

      const sculptRow = document.createElement('div');
      sculptRow.className = 'folder-sculpt-row';

      const symKnob = this._makeKnob(ui, 'symmetry', {
        label: 'SYM',
        min: -1,
        max: 1,
        bipolar: true,
        value: mod.getParam('symmetry'),
        defaultValue: 0,
        size: 'sm',
        accentColor: '#ffbe3b',
        format: FMT.bipolarPct,
        onChange: (v) => mod.setParam('symmetry', v)
      });

      const toneKnob = this._makeKnob(ui, 'tone', {
        label: 'TONE',
        min: 350,
        max: 16000,
        curve: 'exp',
        value: mod.getParam('tone'),
        defaultValue: 9500,
        size: 'sm',
        accentColor: '#d07aff',
        format: FMT.hz,
        onChange: (v) => mod.setParam('tone', v)
      });

      const cvKnob = this._makeKnob(ui, 'cvAmount', {
        label: 'CV',
        min: -1,
        max: 1,
        bipolar: true,
        value: mod.getParam('cvAmount'),
        defaultValue: 0.55,
        size: 'sm',
        accentColor: '#38f8b0',
        format: FMT.bipolarPct,
        onChange: (v) => mod.setParam('cvAmount', v)
      });

      sculptRow.appendChild(symKnob.el);
      sculptRow.appendChild(toneKnob.el);
      sculptRow.appendChild(cvKnob.el);
      sculptSub.appendChild(sculptRow);
      body.appendChild(sculptSub);

      ui.folderBarFill = barFill;
      ui.folderLed = satLed;

      mod.onParamChange((k, v) => {
        if (k === 'mode') modeSwitch.setValue(v);
      });
    }

    // -------------------------------------------------------------------------
    // 7. Dual VCA Faceplate
    // -------------------------------------------------------------------------
    _buildVcaUi(mod, body, ui) {
      const buildChannel = (key, title) => {
        const sub = document.createElement('div');
        sub.className = 'module-subpanel';
        sub.style.alignItems = 'center';

        const lbl = document.createElement('span');
        lbl.className = 'subpanel-label';
        lbl.textContent = title;
        sub.appendChild(lbl);

        const k = this._makeKnob(ui, key, {
          label: 'INIT GAIN',
          min: 0,
          max: 1,
          value: mod.getParam(key),
          defaultValue: 0,
          size: 'md',
          accentColor: '#5c6bc0',
          format: FMT.pct,
          onChange: (v) => mod.setParam(key, v)
        });
        sub.appendChild(k.el);
        return sub;
      };

      body.appendChild(buildChannel('gainA', 'VCA CHANNEL 1'));
      body.appendChild(buildChannel('gainB', 'VCA CHANNEL 2'));
    }

    // -------------------------------------------------------------------------
    // 8. Stereo Delay & Reverb Faceplate
    // -------------------------------------------------------------------------
    _buildFxUi(mod, body, ui) {
      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';

      const specs = [
        { key: 'delayTime', label: 'DELAY TIME', min: 0.02, max: 1.0, def: 0.31, curve: 'exp', fmt: FMT.msOrSec },
        { key: 'feedback',  label: 'FEEDBACK',   min: 0.0,  max: 0.86, def: 0.42, curve: 'linear', fmt: FMT.pct },
        { key: 'reverb',    label: 'REVERB',     min: 0.0,  max: 1.0,  def: 0.38, curve: 'linear', fmt: FMT.pct },
        { key: 'dryWet',    label: 'DRY / WET',  min: 0.0,  max: 1.0,  def: 0.36, curve: 'linear', fmt: FMT.pct }
      ];

      for (const s of specs) {
        const k = this._makeKnob(ui, s.key, {
          label: s.label,
          min: s.min,
          max: s.max,
          value: mod.getParam(s.key),
          defaultValue: s.def,
          curve: s.curve,
          size: 'md',
          accentColor: '#26c6da',
          format: s.fmt,
          onChange: (v) => mod.setParam(s.key, v)
        });
        grid.appendChild(k.el);
      }

      body.appendChild(grid);

      const badge = document.createElement('div');
      badge.className = 'module-subpanel';
      badge.innerHTML = `<span class="subpanel-label" style="text-align:center;">PING-PONG + CONVOLVER</span>`;
      body.appendChild(badge);
    }

    // -------------------------------------------------------------------------
    // 9. Oscilloscope (WAVE / FFT / XY) & Master Out Faceplate
    // -------------------------------------------------------------------------
    _buildMasterUi(mod, body, ui) {
      const modeSwitch = this._createSegmentedSwitch(
        [
          { value: 'wave', label: 'WAVE', title: 'Oszilloskop Wellenform' },
          { value: 'fft',  label: 'FFT',  title: 'Echtzeit-Spektrumanalyzer' },
          { value: 'xy',   label: 'XY',   title: 'Stereo Lissajous XY-Phase' }
        ],
        mod.getParam('scopeMode') || 'wave',
        (v) => mod.setParam('scopeMode', v)
      );
      body.appendChild(modeSwitch.el);

      const bezel = document.createElement('div');
      bezel.className = 'scope-bezel';

      const canvas = document.createElement('canvas');
      canvas.className = 'scope-canvas';
      canvas.width = 216;
      canvas.height = 86;
      bezel.appendChild(canvas);
      body.appendChild(bezel);

      const controlsRow = document.createElement('div');
      controlsRow.className = 'master-controls-row';

      const volKnob = this._makeKnob(ui, 'volume', {
        label: 'MASTER VOL',
        min: 0,
        max: 1.2,
        value: mod.getParam('volume'),
        defaultValue: 0.78,
        size: 'lg',
        accentColor: '#38f8b0',
        format: FMT.pct,
        onChange: (v) => mod.setParam('volume', v)
      });

      const vuBox = document.createElement('div');
      vuBox.className = 'vu-meter-box';

      const clipRow = document.createElement('div');
      clipRow.className = 'clip-indicator';
      const clipLed = document.createElement('span');
      clipLed.className = 'led led--clip';
      const clipLbl = document.createElement('span');
      clipLbl.textContent = 'CLIP';
      clipRow.appendChild(clipLed);
      clipRow.appendChild(clipLbl);

      const vuTrack = document.createElement('div');
      vuTrack.className = 'vu-bar-track';
      const vuFill = document.createElement('div');
      vuFill.className = 'vu-bar-fill';
      vuTrack.appendChild(vuFill);

      vuBox.appendChild(clipRow);
      vuBox.appendChild(vuTrack);

      controlsRow.appendChild(volKnob.el);
      controlsRow.appendChild(vuBox);
      body.appendChild(controlsRow);

      ui.scopeCanvas = canvas;
      ui.scopeCtx = canvas.getContext('2d');
      ui.clipLed = clipLed;
      ui.vuFill = vuFill;
      ui.fftPeaks = new Float32Array(48);
    }

    // -------------------------------------------------------------------------
    // 11. Noise & Sample/Hold + Slew Limiter Faceplate
    // -------------------------------------------------------------------------
    _buildNoiseShUi(mod, body, ui) {
      const statusRow = document.createElement('div');
      statusRow.className = 'sh-status-row';
      const trigLed = document.createElement('span');
      trigLed.className = 'led led--gate';
      const voltReadout = document.createElement('span');
      voltReadout.className = 'sh-voltage-readout';
      voltReadout.textContent = '0.00 V';
      const valLed = document.createElement('span');
      valLed.className = 'led';
      statusRow.appendChild(trigLed);
      statusRow.appendChild(voltReadout);
      statusRow.appendChild(valLed);
      body.appendChild(statusRow);

      const sampleBtn = document.createElement('button');
      sampleBtn.type = 'button';
      sampleBtn.className = 'panel-btn';
      sampleBtn.textContent = 'SAMPLE NOW';
      sampleBtn.title = 'Manuellen Sample & Hold Impuls auslösen';
      sampleBtn.addEventListener('click', () => mod.triggerSample());
      body.appendChild(sampleBtn);

      const sub = document.createElement('div');
      sub.className = 'module-subpanel';
      sub.innerHTML = `<span class="subpanel-label" style="text-align:center;">S&H + SLEW LIMITER</span>`;
      const row = document.createElement('div');
      row.className = 'knob-row';

      const rangeK = this._makeKnob(ui, 'range', {
        label: 'RANGE',
        min: 0,
        max: 1,
        value: mod.getParam('range'),
        defaultValue: 0.78,
        size: 'md',
        accentColor: '#f472b6',
        format: FMT.pct,
        onChange: (v) => mod.setParam('range', v)
      });
      const slewK = this._makeKnob(ui, 'slew', {
        label: 'SLEW',
        min: 0,
        max: 0.4,
        value: mod.getParam('slew'),
        defaultValue: 0.025,
        size: 'md',
        accentColor: '#38f8b0',
        format: FMT.msOrSec,
        onChange: (v) => mod.setParam('slew', v)
      });

      row.appendChild(rangeK.el);
      row.appendChild(slewK.el);
      sub.appendChild(row);
      body.appendChild(sub);

      ui.shTrigLed = trigLed;
      ui.shValLed = valLed;
      ui.shVoltReadout = voltReadout;
    }

    // -------------------------------------------------------------------------
    // 12. Euclidean Rhythm & Clock Divider Faceplate
    // -------------------------------------------------------------------------
    _buildEuclidUi(mod, body, ui) {
      const topRow = document.createElement('div');
      topRow.className = 'euclid-top-row';

      const ringWrap = document.createElement('div');
      ringWrap.className = 'euclid-ring-wrap';
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 68 68');
      svg.setAttribute('class', 'euclid-svg');
      ringWrap.appendChild(svg);

      const sideCtrl = document.createElement('div');
      sideCtrl.className = 'euclid-side-ctrl';

      const clkBtn = document.createElement('button');
      clkBtn.type = 'button';
      clkBtn.className = `panel-btn panel-btn--play ${mod.getParam('internalClock') ? 'is-playing' : ''}`;
      const hitLed = document.createElement('span');
      hitLed.className = 'led led--gate';
      const clkTxt = document.createElement('span');
      clkTxt.textContent = mod.getParam('internalClock') ? 'STOP CLK' : 'INT CLK';
      clkBtn.appendChild(hitLed);
      clkBtn.appendChild(clkTxt);
      clkBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        mod.setParam('internalClock', !mod.getParam('internalClock'));
      });

      const divSwitch = this._createSegmentedSwitch(
        [
          { value: 2, label: '/2' },
          { value: 3, label: '/3' },
          { value: 4, label: '/4' },
          { value: 8, label: '/8' }
        ],
        mod.getParam('divider'),
        (v) => mod.setParam('divider', v)
      );

      sideCtrl.appendChild(clkBtn);
      sideCtrl.appendChild(divSwitch.el);

      topRow.appendChild(ringWrap);
      topRow.appendChild(sideCtrl);
      body.appendChild(topRow);

      const knobsGrid = document.createElement('div');
      knobsGrid.className = 'euclid-knobs-grid';

      const stepsK = this._makeKnob(ui, 'steps', {
        label: 'STEPS',
        min: 1,
        max: 16,
        step: 1,
        value: mod.getParam('steps'),
        defaultValue: 16,
        size: 'sm',
        accentColor: '#29b6f6',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('steps', v)
      });
      const hitsK = this._makeKnob(ui, 'hits', {
        label: 'HITS',
        min: 0,
        max: 16,
        step: 1,
        value: mod.getParam('hits'),
        defaultValue: 5,
        size: 'sm',
        accentColor: '#ffca28',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('hits', v)
      });
      const rotK = this._makeKnob(ui, 'rotate', {
        label: 'ROT',
        min: 0,
        max: 15,
        step: 1,
        value: mod.getParam('rotate'),
        defaultValue: 0,
        size: 'sm',
        accentColor: '#d07aff',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('rotate', v)
      });
      const bpmK = this._makeKnob(ui, 'bpm', {
        label: 'BPM',
        min: 60,
        max: 200,
        step: 1,
        value: mod.getParam('bpm'),
        defaultValue: 128,
        size: 'sm',
        accentColor: '#38f8b0',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('bpm', v)
      });

      knobsGrid.appendChild(stepsK.el);
      knobsGrid.appendChild(hitsK.el);
      knobsGrid.appendChild(rotK.el);
      knobsGrid.appendChild(bpmK.el);
      body.appendChild(knobsGrid);

      ui.euclidSvg = svg;
      ui.euclidHitLed = hitLed;
      ui.euclidLastSig = '';

      mod.onParamChange((k, v) => {
        if (k === 'internalClock') {
          clkBtn.classList.toggle('is-playing', Boolean(v));
          clkTxt.textContent = v ? 'STOP CLK' : 'INT CLK';
        }
      });
    }

    // -------------------------------------------------------------------------
    // 13. Turing Machine & Scale Quantizer Faceplate
    // -------------------------------------------------------------------------
    _buildTuringUi(mod, body, ui) {
      const disp = document.createElement('div');
      disp.className = 'turing-display';
      const ledsWrap = document.createElement('div');
      ledsWrap.className = 'turing-leds';
      ui.turingLeds = [];
      for (let i = 0; i < 8; i++) {
        const l = document.createElement('span');
        l.className = 'turing-bit-led';
        ledsWrap.appendChild(l);
        ui.turingLeds.push(l);
      }
      const noteBadge = document.createElement('span');
      noteBadge.className = 'turing-note-badge';
      noteBadge.textContent = 'C3';
      disp.appendChild(ledsWrap);
      disp.appendChild(noteBadge);
      body.appendChild(disp);

      const scaleSwitch = this._createSegmentedSwitch(
        [
          { value: 'minor',  label: 'MIN' },
          { value: 'penta',  label: 'PNT' },
          { value: 'phryg',  label: 'PHR' },
          { value: 'dorian', label: 'DOR' },
          { value: 'chrom',  label: 'CHR' }
        ],
        mod.getParam('scale'),
        (v) => mod.setParam('scale', v)
      );
      body.appendChild(scaleSwitch.el);

      const opsRow = document.createElement('div');
      opsRow.className = 'turing-ops-row';
      const rndBtn = document.createElement('button');
      rndBtn.type = 'button';
      rndBtn.className = 'panel-btn';
      rndBtn.style.height = '21px';
      rndBtn.textContent = 'SEED RND';
      rndBtn.addEventListener('click', () => mod.randomizeRegister());

      const stepBtn = document.createElement('button');
      stepBtn.type = 'button';
      stepBtn.className = 'panel-btn';
      stepBtn.style.height = '21px';
      stepBtn.textContent = 'STEP';
      stepBtn.addEventListener('click', () => mod.stepClock());
      opsRow.appendChild(rndBtn);
      opsRow.appendChild(stepBtn);
      body.appendChild(opsRow);

      const knobs = document.createElement('div');
      knobs.className = 'euclid-knobs-grid';

      const lockK = this._makeKnob(ui, 'lock', {
        label: 'LOCK',
        min: 0,
        max: 1,
        value: mod.getParam('lock'),
        defaultValue: 0.82,
        size: 'sm',
        accentColor: '#38f8b0',
        format: FMT.pct,
        onChange: (v) => mod.setParam('lock', v)
      });
      const lenK = this._makeKnob(ui, 'length', {
        label: 'LEN',
        min: 2,
        max: 16,
        step: 1,
        value: mod.getParam('length'),
        defaultValue: 8,
        size: 'sm',
        accentColor: '#29b6f6',
        format: (v) => `${Math.round(v)}`,
        onChange: (v) => mod.setParam('length', v)
      });
      const rngK = this._makeKnob(ui, 'range', {
        label: 'OCT',
        min: 0.5,
        max: 3.0,
        value: mod.getParam('range'),
        defaultValue: 1.5,
        size: 'sm',
        accentColor: '#ffca28',
        format: (v) => `${v.toFixed(1)}v`,
        onChange: (v) => mod.setParam('range', v)
      });
      const rootK = this._makeKnob(ui, 'root', {
        label: 'ROOT',
        min: 0,
        max: 11,
        step: 1,
        value: mod.getParam('root'),
        defaultValue: 0,
        size: 'sm',
        accentColor: '#a3e635',
        format: FMT.rootNote,
        onChange: (v) => mod.setParam('root', v)
      });

      knobs.appendChild(lockK.el);
      knobs.appendChild(lenK.el);
      knobs.appendChild(rngK.el);
      knobs.appendChild(rootK.el);
      body.appendChild(knobs);

      ui.turingNoteBadge = noteBadge;
    }

    // -------------------------------------------------------------------------
    // 14. Analog Drum Voice Faceplate (808/909 Kick + Snare / Hi-Hat)
    // -------------------------------------------------------------------------
    _buildDrumUi(mod, body, ui) {
      // Kick Section
      const kickSub = document.createElement('div');
      kickSub.className = 'module-subpanel';
      const kickHead = document.createElement('div');
      kickHead.className = 'drum-head-row';
      const kickLbl = document.createElement('span');
      kickLbl.className = 'subpanel-label';
      kickLbl.textContent = '808 / 909 KICK';
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'drum-trig-btn';
      const kickLed = document.createElement('span');
      kickLed.className = 'led led--step';
      kickBtn.appendChild(kickLed);
      kickBtn.appendChild(document.createTextNode('HIT'));
      kickBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        mod.triggerKick();
      });
      kickHead.appendChild(kickLbl);
      kickHead.appendChild(kickBtn);
      kickSub.appendChild(kickHead);

      const kickKnobs = document.createElement('div');
      kickKnobs.className = 'folder-sculpt-row';
      kickKnobs.appendChild(this._makeKnob(ui, 'kickTune', {
        label: 'TUNE', min: 36, max: 92, step: 1, value: mod.getParam('kickTune'), defaultValue: 52,
        size: 'sm', accentColor: '#ff4757', format: FMT.hz, onChange: (v) => mod.setParam('kickTune', v)
      }).el);
      kickKnobs.appendChild(this._makeKnob(ui, 'kickDecay', {
        label: 'DECAY', min: 0.06, max: 0.85, curve: 'exp', value: mod.getParam('kickDecay'), defaultValue: 0.34,
        size: 'sm', accentColor: '#ff4757', format: FMT.msOrSec, onChange: (v) => mod.setParam('kickDecay', v)
      }).el);
      kickKnobs.appendChild(this._makeKnob(ui, 'kickPunch', {
        label: 'PUNCH', min: 0, max: 1, value: mod.getParam('kickPunch'), defaultValue: 0.78,
        size: 'sm', accentColor: '#ff9800', format: FMT.pct, onChange: (v) => mod.setParam('kickPunch', v)
      }).el);
      kickSub.appendChild(kickKnobs);
      body.appendChild(kickSub);

      // Percussion (Snare / Hat) Section
      const percSub = document.createElement('div');
      percSub.className = 'module-subpanel';
      const percHead = document.createElement('div');
      percHead.className = 'drum-head-row';
      const percSw = this._createSegmentedSwitch(
        [
          { value: 'snare', label: 'SNR' },
          { value: 'hat',   label: 'HAT' }
        ],
        mod.getParam('percMode'),
        (v) => mod.setParam('percMode', v)
      );
      percSw.el.style.width = '76px';
      const percBtn = document.createElement('button');
      percBtn.type = 'button';
      percBtn.className = 'drum-trig-btn';
      const percLed = document.createElement('span');
      percLed.className = 'led led--gate';
      percBtn.appendChild(percLed);
      percBtn.appendChild(document.createTextNode('HIT'));
      percBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        mod.triggerPerc();
      });
      percHead.appendChild(percSw.el);
      percHead.appendChild(percBtn);
      percSub.appendChild(percHead);

      const percKnobs = document.createElement('div');
      percKnobs.className = 'knob-row';
      percKnobs.appendChild(this._makeKnob(ui, 'percTone', {
        label: 'TONE', min: 500, max: 10000, curve: 'exp', value: mod.getParam('percTone'), defaultValue: 4200,
        size: 'sm', accentColor: '#ffca28', format: FMT.hz, onChange: (v) => mod.setParam('percTone', v)
      }).el);
      percKnobs.appendChild(this._makeKnob(ui, 'percDecay', {
        label: 'DECAY', min: 0.025, max: 0.45, curve: 'exp', value: mod.getParam('percDecay'), defaultValue: 0.11,
        size: 'sm', accentColor: '#ffca28', format: FMT.msOrSec, onChange: (v) => mod.setParam('percDecay', v)
      }).el);
      percSub.appendChild(percKnobs);
      body.appendChild(percSub);

      ui.kickLed = kickLed;
      ui.percLed = percLed;
    }

    // -------------------------------------------------------------------------
    // 15. Granular / Cloud Shimmer Faceplate
    // -------------------------------------------------------------------------
    _buildShimmerUi(mod, body, ui) {
      const freezeBtn = document.createElement('button');
      freezeBtn.type = 'button';
      freezeBtn.className = `panel-btn panel-btn--freeze ${mod.getParam('freeze') ? 'is-frozen' : ''}`;
      freezeBtn.textContent = mod.getParam('freeze') ? '❄ FROZEN' : '❄ FREEZE CLOUD';
      freezeBtn.title = 'Cloud-Buffer einfrieren für endlose Ambient-Drones';
      freezeBtn.addEventListener('click', () => {
        mod.setParam('freeze', !mod.getParam('freeze'));
      });
      body.appendChild(freezeBtn);

      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';
      const specs = [
        { key: 'size',    label: 'SIZE',    min: 0.06, max: 0.68, def: 0.34, curve: 'exp',    fmt: FMT.msOrSec },
        { key: 'shimmer', label: 'SHIMMER', min: 0.0,  max: 0.84, def: 0.56, curve: 'linear', fmt: FMT.pct },
        { key: 'density', label: 'DENSITY', min: 0.0,  max: 1.0,  def: 0.62, curve: 'linear', fmt: FMT.pct },
        { key: 'dryWet',  label: 'DRY/WET', min: 0.0,  max: 1.0,  def: 0.55, curve: 'linear', fmt: FMT.pct }
      ];
      for (const s of specs) {
        const k = this._makeKnob(ui, s.key, {
          label: s.label, min: s.min, max: s.max, value: mod.getParam(s.key), defaultValue: s.def,
          curve: s.curve, size: 'md', accentColor: '#38bdf8', format: s.fmt,
          onChange: (v) => mod.setParam(s.key, v)
        });
        grid.appendChild(k.el);
      }
      body.appendChild(grid);

      mod.onParamChange((k, v) => {
        if (k === 'freeze') {
          freezeBtn.classList.toggle('is-frozen', Boolean(v));
          freezeBtn.textContent = v ? '❄ FROZEN' : '❄ FREEZE CLOUD';
        }
      });
    }

    // -------------------------------------------------------------------------
    // 16. MIDI-to-CV & Playable Mini Keyboard Faceplate
    // -------------------------------------------------------------------------
    _buildMidiCvUi(mod, body, ui) {
      const statusBar = document.createElement('div');
      statusBar.className = 'midi-status-bar';
      const led = document.createElement('span');
      led.className = 'led led--gate';
      const statusTxt = document.createElement('span');
      statusTxt.className = 'midi-status-text';
      statusTxt.textContent = 'PC-Tasten A–K';
      const noteTxt = document.createElement('span');
      noteTxt.style.fontWeight = '800';
      noteTxt.style.color = '#38f8b0';
      noteTxt.textContent = 'C3';
      statusBar.appendChild(led);
      statusBar.appendChild(statusTxt);
      statusBar.appendChild(noteTxt);
      body.appendChild(statusBar);

      const midiBtn = document.createElement('button');
      midiBtn.type = 'button';
      midiBtn.className = 'panel-btn';
      midiBtn.style.height = '22px';
      midiBtn.textContent = 'USB MIDI VERBINDEN';
      midiBtn.addEventListener('click', () => mod.connectWebMidi());
      body.appendChild(midiBtn);

      mod.onMidiStatusChange((txt) => {
        statusTxt.textContent = txt;
      });

      const octRow = document.createElement('div');
      octRow.className = 'midi-oct-row';
      const octDown = document.createElement('button');
      octDown.type = 'button';
      octDown.className = 'seq16-op-btn';
      octDown.style.width = '34px';
      octDown.textContent = 'OCT-';
      octDown.addEventListener('click', () => mod.setParam('octave', DSP.clamp(mod.getParam('octave') - 1, 1, 5)));

      const octLbl = document.createElement('span');
      octLbl.className = 'subpanel-label';
      octLbl.textContent = `OCT C${mod.getParam('octave')} (Z/X)`;

      const octUp = document.createElement('button');
      octUp.type = 'button';
      octUp.className = 'seq16-op-btn';
      octUp.style.width = '34px';
      octUp.textContent = 'OCT+';
      octUp.addEventListener('click', () => mod.setParam('octave', DSP.clamp(mod.getParam('octave') + 1, 1, 5)));

      octRow.appendChild(octDown);
      octRow.appendChild(octLbl);
      octRow.appendChild(octUp);
      body.appendChild(octRow);

      const knobsRow = document.createElement('div');
      knobsRow.className = 'knob-row';
      knobsRow.appendChild(this._makeKnob(ui, 'glide', {
        label: 'GLIDE', min: 0, max: 0.25, value: mod.getParam('glide'), defaultValue: 0.015,
        size: 'sm', accentColor: '#60a5fa', format: FMT.msOrSec, onChange: (v) => mod.setParam('glide', v)
      }).el);
      knobsRow.appendChild(this._makeKnob(ui, 'modWheel', {
        label: 'MOD CV', min: 0, max: 1, value: mod.getParam('modWheel'), defaultValue: 0,
        size: 'sm', accentColor: '#d07aff', format: FMT.pct, onChange: (v) => mod.setParam('modWheel', v)
      }).el);
      body.appendChild(knobsRow);

      // Interactive Playable 1-Octave Mini Piano Keyboard
      const kbd = document.createElement('div');
      kbd.className = 'mini-keyboard';
      ui.pianoKeys = new Map();

      const whiteNotes = [
        { semi: 0, lbl: 'A' }, { semi: 2, lbl: 'S' }, { semi: 4, lbl: 'D' },
        { semi: 5, lbl: 'F' }, { semi: 7, lbl: 'G' }, { semi: 9, lbl: 'H' },
        { semi: 11, lbl: 'J' }, { semi: 12, lbl: 'K' }
      ];
      const blackNotes = [
        { semi: 1, left: '8.5%' }, { semi: 3, left: '21%' },
        { semi: 6, left: '46%' },  { semi: 8, left: '58.5%' }, { semi: 10, left: '71%' }
      ];

      const bindKeyEl = (el, semi) => {
        let activeMidi = null;
        el.addEventListener('pointerdown', async (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          if (!this.engine.isPowered) await this._handlePowerOn();
          activeMidi = (mod.getParam('octave') + 1) * 12 + semi;
          mod.noteOn(activeMidi, 0.9);
        });
        const up = () => {
          if (activeMidi !== null) {
            mod.noteOff(activeMidi);
            activeMidi = null;
          }
        };
        el.addEventListener('pointerup', up);
        el.addEventListener('pointerleave', up);
        el.addEventListener('pointercancel', up);
        ui.pianoKeys.set(semi, el);
      };

      for (const w of whiteNotes) {
        const k = document.createElement('div');
        k.className = 'piano-key-white';
        k.textContent = w.lbl;
        bindKeyEl(k, w.semi);
        kbd.appendChild(k);
      }
      for (const b of blackNotes) {
        const k = document.createElement('div');
        k.className = 'piano-key-black';
        k.style.left = b.left;
        bindKeyEl(k, b.semi);
        kbd.appendChild(k);
      }
      body.appendChild(kbd);

      ui.midiLed = led;
      ui.midiNoteTxt = noteTxt;
      ui.midiOctLbl = octLbl;

      mod.onParamChange((k, v) => {
        if (k === 'octave') octLbl.textContent = `OCT C${v} (Z/X)`;
        if (k === 'modWheel' && ui.knobs.modWheel) ui.knobs.modWheel.setValue(v, true);
      });
    }

    // -------------------------------------------------------------------------
    // 17. Physical Modeling Resonator Faceplate (String / Bell / Marimba)
    // -------------------------------------------------------------------------
    _buildResonatorUi(mod, body, ui) {
      const modelSw = this._createSegmentedSwitch(
        [
          { value: 'string',  label: 'STR', title: 'Gezupfte Saite (Karplus/Modal)' },
          { value: 'bell',    label: 'BEL', title: 'Metallische Glocke (Inharmonisch)' },
          { value: 'marimba', label: 'MAR', title: 'Holz-Marimba Resonator' }
        ],
        mod.getParam('model'),
        (v) => { mod.setParam('model', v); this._scheduleHistoryPush(); }
      );
      body.appendChild(modelSw.el);

      const strumBtn = document.createElement('button');
      strumBtn.type = 'button';
      strumBtn.className = 'panel-btn';
      const strumLed = document.createElement('span');
      strumLed.className = 'led led--gate';
      strumBtn.appendChild(strumLed);
      strumBtn.appendChild(document.createTextNode('STRUM / PLUCK'));
      strumBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        mod.strum();
      });
      body.appendChild(strumBtn);

      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';
      grid.appendChild(this._makeKnob(ui, 'tune', {
        label: 'TUNE', min: -24, max: 24, step: 1, bipolar: true, value: mod.getParam('tune'), defaultValue: 0,
        size: 'sm', accentColor: '#f59e0b', format: FMT.semi, onChange: (v) => mod.setParam('tune', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'damping', {
        label: 'DAMP', min: 0.08, max: 1.0, value: mod.getParam('damping'), defaultValue: 0.65,
        size: 'sm', accentColor: '#10b981', format: FMT.pct, onChange: (v) => mod.setParam('damping', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'brightness', {
        label: 'BRIGHT', min: 0, max: 1, value: mod.getParam('brightness'), defaultValue: 0.62,
        size: 'sm', accentColor: '#38bdf8', format: FMT.pct, onChange: (v) => mod.setParam('brightness', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'structure', {
        label: 'STRUCT', min: 0, max: 1, value: mod.getParam('structure'), defaultValue: 0.25,
        size: 'sm', accentColor: '#d07aff', format: FMT.pct, onChange: (v) => mod.setParam('structure', v)
      }).el);
      body.appendChild(grid);

      ui.resStrumLed = strumLed;
    }

    // -------------------------------------------------------------------------
    // 18. SuperSaw, Chord & Formant VCO Faceplate
    // -------------------------------------------------------------------------
    _buildChordVcoUi(mod, body, ui) {
      const modeSw = this._createSegmentedSwitch(
        [
          { value: 'supersaw', label: 'SAW', title: '5-Voice Stereo SuperSaw' },
          { value: 'chord',    label: 'CHD', title: '4-Voice Poly Chord Oscillator' },
          { value: 'formant',  label: 'VOW', title: 'Vokal Formant Morph (A-E-I-O-U)' }
        ],
        mod.getParam('mode'),
        (v) => { mod.setParam('mode', v); this._scheduleHistoryPush(); }
      );
      body.appendChild(modeSw.el);

      const badge = document.createElement('div');
      badge.className = 'chord-badge';
      badge.textContent = 'MIN7';
      body.appendChild(badge);

      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';
      grid.appendChild(this._makeKnob(ui, 'coarse', {
        label: 'COARSE', min: -24, max: 24, step: 1, bipolar: true, value: mod.getParam('coarse'), defaultValue: 0,
        size: 'sm', accentColor: '#ec4899', format: FMT.semi, onChange: (v) => mod.setParam('coarse', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'morph', {
        label: 'MORPH', min: 0, max: 1, value: mod.getParam('morph'), defaultValue: 0.62,
        size: 'sm', accentColor: '#a855f7', format: FMT.pct, onChange: (v) => mod.setParam('morph', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'cvAmount', {
        label: 'CV ATTEN', min: -1, max: 1, bipolar: true, value: mod.getParam('cvAmount'), defaultValue: 0.45,
        size: 'sm', accentColor: '#ffca28', format: FMT.bipolarPct, onChange: (v) => mod.setParam('cvAmount', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'level', {
        label: 'LEVEL', min: 0, max: 1, value: mod.getParam('level'), defaultValue: 0.78,
        size: 'sm', accentColor: '#38f8b0', format: FMT.pct, onChange: (v) => mod.setParam('level', v)
      }).el);
      body.appendChild(grid);

      ui.chordBadge = badge;
    }

    // -------------------------------------------------------------------------
    // 19. Dual MATHS Function Generator Faceplate
    // -------------------------------------------------------------------------
    _buildMathsUi(mod, body, ui) {
      ui.mathsLeds = [];
      for (const n of [1, 2]) {
        const sub = document.createElement('div');
        sub.className = 'module-subpanel';

        const head = document.createElement('div');
        head.className = 'maths-ch-head';
        const lbl = document.createElement('span');
        lbl.className = 'subpanel-label';
        lbl.textContent = `FUNC CH ${n}`;

        const grp = document.createElement('div');
        grp.className = 'maths-btn-grp';
        const led = document.createElement('span');
        led.className = 'led';

        const trigBtn = document.createElement('button');
        trigBtn.type = 'button';
        trigBtn.className = 'seq16-op-btn';
        trigBtn.style.padding = '0 5px';
        trigBtn.textContent = 'TRIG';
        trigBtn.addEventListener('click', async () => {
          if (!this.engine.isPowered) await this._handlePowerOn();
          mod.triggerChannel(n - 1);
        });

        const cycBtn = document.createElement('button');
        cycBtn.type = 'button';
        cycBtn.className = `seq16-op-btn maths-cycle-btn ${mod.getParam(`cycle${n}`) ? 'is-cycling' : ''}`;
        cycBtn.style.padding = '0 5px';
        cycBtn.textContent = 'CYC';
        cycBtn.title = 'Cycle-Modus (Selbstschwingend)';
        cycBtn.addEventListener('click', () => {
          const next = !mod.getParam(`cycle${n}`);
          mod.setParam(`cycle${n}`, next);
          cycBtn.classList.toggle('is-cycling', next);
          this._scheduleHistoryPush();
        });

        grp.appendChild(led);
        grp.appendChild(trigBtn);
        grp.appendChild(cycBtn);
        head.appendChild(lbl);
        head.appendChild(grp);
        sub.appendChild(head);

        const row = document.createElement('div');
        row.className = 'folder-sculpt-row';
        row.appendChild(this._makeKnob(ui, `rise${n}`, {
          label: 'RISE', min: 0.004, max: 3.0, curve: 'exp', value: mod.getParam(`rise${n}`), defaultValue: 0.1,
          size: 'xs', accentColor: '#f59e0b', format: FMT.msOrSec, onChange: (v) => mod.setParam(`rise${n}`, v)
        }).el);
        row.appendChild(this._makeKnob(ui, `fall${n}`, {
          label: 'FALL', min: 0.006, max: 3.5, curve: 'exp', value: mod.getParam(`fall${n}`), defaultValue: 0.45,
          size: 'xs', accentColor: '#f59e0b', format: FMT.msOrSec, onChange: (v) => mod.setParam(`fall${n}`, v)
        }).el);
        row.appendChild(this._makeKnob(ui, `atten${n}`, {
          label: 'SUM', min: -1, max: 1, bipolar: true, value: mod.getParam(`atten${n}`), defaultValue: n === 1 ? 0.75 : -0.5,
          size: 'xs', accentColor: '#29b6f6', format: FMT.bipolarPct, onChange: (v) => mod.setParam(`atten${n}`, v)
        }).el);
        sub.appendChild(row);
        body.appendChild(sub);

        ui.mathsLeds.push(led);
      }
    }

    // -------------------------------------------------------------------------
    // 20. Analog Stereo Chorus & 6-Stage Phaser Faceplate
    // -------------------------------------------------------------------------
    _buildChorusUi(mod, body, ui) {
      const modeSw = this._createSegmentedSwitch(
        [
          { value: 'chorus', label: 'CHORUS', title: 'Juno-60 Stereo BBD Chorus' },
          { value: 'phaser', label: 'PHASER', title: '6-Stage Analog Allpass Phaser' }
        ],
        mod.getParam('mode'),
        (v) => { mod.setParam('mode', v); this._scheduleHistoryPush(); }
      );
      body.appendChild(modeSw.el);

      const grid = document.createElement('div');
      grid.className = 'knob-grid-2';
      grid.appendChild(this._makeKnob(ui, 'rate', {
        label: 'RATE', min: 0.08, max: 7.5, curve: 'exp', value: mod.getParam('rate'), defaultValue: 0.55,
        size: 'md', accentColor: '#06b6d4', format: FMT.lfoHz, onChange: (v) => mod.setParam('rate', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'depth', {
        label: 'DEPTH', min: 0, max: 1, value: mod.getParam('depth'), defaultValue: 0.65,
        size: 'md', accentColor: '#6366f1', format: FMT.pct, onChange: (v) => mod.setParam('depth', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'feedback', {
        label: 'FDBK', min: 0, max: 0.82, value: mod.getParam('feedback'), defaultValue: 0.35,
        size: 'md', accentColor: '#a855f7', format: FMT.pct, onChange: (v) => mod.setParam('feedback', v)
      }).el);
      grid.appendChild(this._makeKnob(ui, 'dryWet', {
        label: 'DRY/WET', min: 0, max: 1, value: mod.getParam('dryWet'), defaultValue: 0.52,
        size: 'md', accentColor: '#38f8b0', format: FMT.pct, onChange: (v) => mod.setParam('dryWet', v)
      }).el);
      body.appendChild(grid);

      const badge = document.createElement('div');
      badge.className = 'module-subpanel';
      badge.innerHTML = `<span class="subpanel-label" style="text-align:center;">BBD STEREO / 6-STAGE AP</span>`;
      body.appendChild(badge);
    }

    // -------------------------------------------------------------------------
    // 21. Boolean Gate Logic & VC Stereo Auto-Panner Faceplate
    // -------------------------------------------------------------------------
    _buildLogicPanUi(mod, body, ui) {
      const logicSub = document.createElement('div');
      logicSub.className = 'module-subpanel';
      logicSub.innerHTML = `<span class="subpanel-label" style="text-align:center;">GATE LOGIC</span>`;

      const opSw = this._createSegmentedSwitch(
        [
          { value: 'and', label: 'AND' },
          { value: 'or',  label: 'OR' },
          { value: 'xor', label: 'XOR' }
        ],
        mod.getParam('logicOp'),
        (v) => { mod.setParam('logicOp', v); this._scheduleHistoryPush(); }
      );
      logicSub.appendChild(opSw.el);

      const ledsRow = document.createElement('div');
      ledsRow.className = 'logic-leds-row';
      const mkLed = (txt) => {
        const w = document.createElement('div');
        w.className = 'logic-led-item';
        const l = document.createElement('span');
        l.className = 'led led--gate';
        w.appendChild(l);
        w.appendChild(document.createTextNode(txt));
        ledsRow.appendChild(w);
        return l;
      };
      ui.logicLedA = mkLed('A');
      ui.logicLedB = mkLed('B');
      ui.logicLedOut = mkLed('OUT');
      logicSub.appendChild(ledsRow);
      body.appendChild(logicSub);

      const panSub = document.createElement('div');
      panSub.className = 'module-subpanel';
      panSub.innerHTML = `<span class="subpanel-label" style="text-align:center;">VC STEREO PANNER</span>`;
      const row = document.createElement('div');
      row.className = 'knob-row';
      row.appendChild(this._makeKnob(ui, 'pan', {
        label: 'PAN', min: -1, max: 1, bipolar: true, value: mod.getParam('pan'), defaultValue: 0,
        size: 'sm', accentColor: '#22c55e', format: FMT.bipolarPct, onChange: (v) => mod.setParam('pan', v)
      }).el);
      row.appendChild(this._makeKnob(ui, 'panCv', {
        label: 'PAN CV', min: -1, max: 1, bipolar: true, value: mod.getParam('panCv'), defaultValue: 0.8,
        size: 'sm', accentColor: '#facc15', format: FMT.bipolarPct, onChange: (v) => mod.setParam('panCv', v)
      }).el);
      panSub.appendChild(row);
      body.appendChild(panSub);
    }

    // -------------------------------------------------------------------------
    // 22. Sample Slicer Faceplate (Built-In Banks + Drag-and-Drop Audio File)
    // -------------------------------------------------------------------------
    _buildSamplerUi(mod, body, ui) {
      const bankSw = this._createSegmentedSwitch(
        [
          { value: 'break',  label: 'BRK', title: 'Synthetischer Breakbeat Loop' },
          { value: 'chord',  label: 'CHD', title: 'Dub Minor-9th Chord Stab' },
          { value: 'vocal',  label: 'VOC', title: 'Vocal Formant Chop' },
          { value: 'custom', label: 'USR', title: 'Eigene Audio-Datei (Drop/Klick)' }
        ],
        mod.getParam('bank'),
        (v) => { mod.setParam('bank', v); this._drawSamplerWave(mod, ui); this._scheduleHistoryPush(); }
      );
      body.appendChild(bankSw.el);

      // Drag-and-drop & clickable waveform display
      const dropzone = document.createElement('div');
      dropzone.className = 'sampler-dropzone';
      dropzone.title = 'Klicken oder WAV/MP3 hierher ziehen zum Laden';
      const canvas = document.createElement('canvas');
      canvas.className = 'sampler-canvas';
      canvas.width = 186;
      canvas.height = 46;
      const hint = document.createElement('span');
      hint.className = 'sampler-drop-hint';
      hint.textContent = 'DROP WAV/MP3';
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'audio/*';
      fileInput.hidden = true;
      dropzone.appendChild(canvas);
      dropzone.appendChild(hint);
      dropzone.appendChild(fileInput);

      const handleFile = async (file) => {
        try {
          const name = await mod.loadAudioFile(file);
          bankSw.setValue('custom');
          hint.textContent = name;
          this._drawSamplerWave(mod, ui);
          this._showToast(`Sample geladen: ${name}`);
        } catch (err) {
          this._showToast(`Sample-Fehler: ${err.message}`, true);
        }
      };
      dropzone.addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
      fileInput.addEventListener('change', (e) => { if (e.target.files[0]) handleFile(e.target.files[0]); });
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
      });
      body.appendChild(dropzone);

      const btnRow = document.createElement('div');
      btnRow.className = 'turing-ops-row';
      const trigBtn = document.createElement('button');
      trigBtn.type = 'button';
      trigBtn.className = 'panel-btn';
      trigBtn.style.height = '22px';
      const trigLed = document.createElement('span');
      trigLed.className = 'led led--gate';
      trigBtn.appendChild(trigLed);
      trigBtn.appendChild(document.createTextNode('TRIG'));
      trigBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        mod.triggerSlice();
      });

      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = `panel-btn ${mod.getParam('reverse') ? 'is-pressed' : ''}`;
      revBtn.style.height = '22px';
      revBtn.textContent = '◀ REV';
      revBtn.addEventListener('click', () => {
        const next = !mod.getParam('reverse');
        mod.setParam('reverse', next);
        revBtn.classList.toggle('is-pressed', next);
        this._drawSamplerWave(mod, ui);
        this._scheduleHistoryPush();
      });
      btnRow.appendChild(trigBtn);
      btnRow.appendChild(revBtn);
      body.appendChild(btnRow);

      const knobs = document.createElement('div');
      knobs.className = 'folder-sculpt-row';
      knobs.appendChild(this._makeKnob(ui, 'start', {
        label: 'START', min: 0, max: 0.9, value: mod.getParam('start'), defaultValue: 0,
        size: 'sm', accentColor: '#fb7185', format: FMT.pct,
        onChange: (v) => { mod.setParam('start', v); this._drawSamplerWave(mod, ui); }
      }).el);
      knobs.appendChild(this._makeKnob(ui, 'pitch', {
        label: 'PITCH', min: -12, max: 12, step: 1, bipolar: true, value: mod.getParam('pitch'), defaultValue: 0,
        size: 'sm', accentColor: '#f97316', format: FMT.semi, onChange: (v) => mod.setParam('pitch', v)
      }).el);
      knobs.appendChild(this._makeKnob(ui, 'decay', {
        label: 'DECAY', min: 0.05, max: 2.0, curve: 'exp', value: mod.getParam('decay'), defaultValue: 0.45,
        size: 'sm', accentColor: '#ffca28', format: FMT.msOrSec, onChange: (v) => mod.setParam('decay', v)
      }).el);
      body.appendChild(knobs);

      ui.samplerCanvas = canvas;
      ui.samplerCtx = canvas.getContext('2d');
      ui.samplerTrigLed = trigLed;
      this._drawSamplerWave(mod, ui);
    }

    _drawSamplerWave(mod, ui) {
      if (!ui.samplerCanvas || !ui.samplerCtx) return;
      const ctx = ui.samplerCtx;
      const w = ui.samplerCanvas.width;
      const h = ui.samplerCanvas.height;
      const mid = h * 0.5;
      ctx.fillStyle = '#060b0f';
      ctx.fillRect(0, 0, w, h);

      const buf = mod.getActiveBuffer();
      if (!buf) return;
      const data = buf.getChannelData(0);
      const rev = Boolean(mod.getParam('reverse'));
      const step = Math.max(1, Math.floor(data.length / w));

      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let x = 0; x < w; x++) {
        const sampleIdx = rev ? Math.max(0, data.length - 1 - x * step) : Math.min(data.length - 1, x * step);
        const y = mid - data[sampleIdx] * (h * 0.44);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Start slice marker line
      const sx = DSP.clamp(mod.getParam('start'), 0, 0.92) * w;
      ctx.strokeStyle = '#ffca28';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }

    // -------------------------------------------------------------------------
    // 23. External Mic / Instrument Input + Envelope Follower Faceplate
    // -------------------------------------------------------------------------
    _buildExtMicUi(mod, body, ui) {
      const micBtn = document.createElement('button');
      micBtn.type = 'button';
      micBtn.className = 'panel-btn panel-btn--mic';
      micBtn.textContent = 'MIC AKTIVIEREN';
      micBtn.addEventListener('click', async () => {
        if (!this.engine.isPowered) await this._handlePowerOn();
        const active = await mod.toggleMic();
        micBtn.classList.toggle('is-live', active);
        micBtn.textContent = active ? '● MIC LIVE' : 'MIC AKTIVIEREN';
      });
      body.appendChild(micBtn);

      const statusLbl = document.createElement('div');
      statusLbl.className = 'midi-status-bar';
      statusLbl.textContent = 'Inaktiv (Kopfhörer empf.)';
      body.appendChild(statusLbl);

      const meterBar = document.createElement('div');
      meterBar.className = 'ext-meter-bar';
      const meterFill = document.createElement('div');
      meterFill.className = 'ext-meter-fill';
      meterBar.appendChild(meterFill);
      body.appendChild(meterBar);

      const knobs = document.createElement('div');
      knobs.className = 'knob-row';
      knobs.appendChild(this._makeKnob(ui, 'gain', {
        label: 'PREAMP', min: 0, max: 2.0, value: mod.getParam('gain'), defaultValue: 0.75,
        size: 'md', accentColor: '#ef4444', format: FMT.pct, onChange: (v) => mod.setParam('gain', v)
      }).el);
      knobs.appendChild(this._makeKnob(ui, 'envSens', {
        label: 'ENV SENS', min: 0.2, max: 3.0, value: mod.getParam('envSens'), defaultValue: 1.0,
        size: 'md', accentColor: '#ffca28', format: FMT.pct, onChange: (v) => mod.setParam('envSens', v)
      }).el);
      body.appendChild(knobs);

      ui.extStatus = statusLbl;
      ui.extMeterFill = meterFill;
    }

    // -------------------------------------------------------------------------
    // Real-Time Visual Loop (Oscilloscope, LEDs, Sequencer Step Highlight, VU)
    // -------------------------------------------------------------------------
    _visualLoop() {
      for (const entry of this.moduleViews.values()) {
        const { mod, ui } = entry;

        if (mod.type === 'seq16') {
          const st = mod.getVisualState();
          ui.gateLed.classList.toggle('is-on', st.gateHigh);
          ui.glideLed.classList.toggle('is-gliding', st.gliding);
          for (let i = 0; i < 16; i++) {
            const active = st.playing && st.currentStep === i;
            const outOfRange = i >= st.patternLength;
            ui.stepLeds[i].classList.toggle('is-active-step', active);
            ui.stepCells[i].classList.toggle('is-current', active);
            ui.stepCells[i].classList.toggle('is-out-of-range', outOfRange);
          }
        } else if (mod.type === 'sequencer') {
          const st = mod.getVisualState();
          ui.gateLed.classList.toggle('is-on', st.gateHigh);
          for (let i = 0; i < 8; i++) {
            const active = st.playing && st.currentStep === i;
            ui.stepLeds[i].classList.toggle('is-active-step', active);
            ui.stepCells[i].classList.toggle('is-current', active);
          }
        } else if (mod.type === 'adsr') {
          const st = mod.getVisualState();
          const lvl = st.level;
          this._portActivityCache.set(`${mod.id}:env_out`, lvl);
          if (lvl > 0.02) {
            ui.envLed.style.backgroundColor = `rgba(255, 202, 40, ${0.25 + lvl * 0.75})`;
            ui.envLed.style.boxShadow = `0 0 ${Math.round(4 + lvl * 12)}px rgba(255, 202, 40, ${0.4 + lvl * 0.6})`;
          } else {
            ui.envLed.style.backgroundColor = '#22262e';
            ui.envLed.style.boxShadow = 'inset 0 1px 2px rgba(0,0,0,0.8)';
          }
        } else if (mod.type === 'lfo') {
          const st = mod.getVisualState();
          this._portActivityCache.set(`${mod.id}:out_a`, Math.abs(st.valA));
          this._portActivityCache.set(`${mod.id}:out_b`, Math.abs(st.valB));
          this._renderBipolarLed(ui.lfoLeds.A, st.valA);
          this._renderBipolarLed(ui.lfoLeds.B, st.valB);
        } else if (mod.type === 'folder') {
          const st = mod.getVisualState();
          const act = st.activity;
          this._portActivityCache.set(`${mod.id}:audio_out`, act);
          ui.folderBarFill.style.width = `${Math.round(act * 100)}%`;
          if (act > 0.04) {
            const hotColor = st.mode === 'fold' || st.mode === 'dual'
              ? `rgba(255, 78, 170, ${0.3 + act * 0.7})`
              : `rgba(255, 94, 58, ${0.3 + act * 0.7})`;
            ui.folderLed.style.backgroundColor = hotColor;
            ui.folderLed.style.boxShadow = `0 0 ${Math.round(4 + act * 11)}px ${hotColor}`;
          } else {
            ui.folderLed.style.backgroundColor = '#22262e';
            ui.folderLed.style.boxShadow = 'inset 0 1px 2px rgba(0,0,0,0.8)';
          }
        } else if (mod.type === 'noise_sh') {
          const st = mod.getVisualState();
          this._portActivityCache.set(`${mod.id}:sh_out`, Math.min(1, Math.abs(st.value)));
          ui.shTrigLed.classList.toggle('is-on', st.trigFlash);
          ui.shVoltReadout.textContent = `${st.value >= 0 ? '+' : ''}${st.value.toFixed(2)} V`;
          this._renderBipolarLed(ui.shValLed, st.value);
        } else if (mod.type === 'euclid') {
          const st = mod.getVisualState();
          ui.euclidHitLed.classList.toggle('is-on', st.hitHigh);
          this._renderEuclidRing(ui, st.pattern, st.currentStep);
        } else if (mod.type === 'turing') {
          const st = mod.getVisualState();
          ui.turingNoteBadge.textContent = st.noteName;
          for (let i = 0; i < 8; i++) {
            ui.turingLeds[i].classList.toggle('is-one', st.bits[i] === 1);
            ui.turingLeds[i].classList.toggle('is-inactive', i >= st.length);
          }
        } else if (mod.type === 'drum') {
          const st = mod.getVisualState();
          ui.kickLed.classList.toggle('is-active-step', st.kickFlash);
          ui.percLed.classList.toggle('is-on', st.percFlash);
        } else if (mod.type === 'midi_cv') {
          const st = mod.getVisualState();
          ui.midiLed.classList.toggle('is-on', st.gateHigh || st.midiFlash);
          ui.midiNoteTxt.textContent = st.activeNoteName;
          const baseMidi = (mod.getParam('octave') + 1) * 12;
          const heldSet = new Set(st.heldNotes);
          for (const [semi, keyEl] of ui.pianoKeys.entries()) {
            keyEl.classList.toggle('is-pressed', heldSet.has(baseMidi + semi));
          }
        } else if (mod.type === 'resonator') {
          const st = mod.getVisualState();
          ui.resStrumLed.classList.toggle('is-on', st.strumFlash);
        } else if (mod.type === 'chord_vco') {
          const st = mod.getVisualState();
          ui.chordBadge.textContent = st.badge;
        } else if (mod.type === 'maths') {
          const st = mod.getVisualState();
          const lvls = [st.lvl1, st.lvl2];
          this._portActivityCache.set(`${mod.id}:out1`, st.lvl1);
          this._portActivityCache.set(`${mod.id}:out2`, st.lvl2);
          this._portActivityCache.set(`${mod.id}:sum_out`, Math.min(1, (st.lvl1 + st.lvl2) * 0.7));
          lvls.forEach((lvl, idx) => {
            const l = ui.mathsLeds[idx];
            if (lvl > 0.03) {
              l.style.backgroundColor = `rgba(245, 158, 11, ${0.25 + lvl * 0.75})`;
              l.style.boxShadow = `0 0 ${Math.round(4 + lvl * 10)}px rgba(245, 158, 11, 0.85)`;
            } else {
              l.style.backgroundColor = '#22262e';
              l.style.boxShadow = 'inset 0 1px 2px rgba(0,0,0,0.8)';
            }
          });
        } else if (mod.type === 'logic_pan') {
          const st = mod.getVisualState();
          ui.logicLedA.classList.toggle('is-on', st.a);
          ui.logicLedB.classList.toggle('is-on', st.b);
          ui.logicLedOut.classList.toggle('is-on', st.out);
        } else if (mod.type === 'sampler') {
          const st = mod.getVisualState();
          ui.samplerTrigLed.classList.toggle('is-on', st.trigFlash);
        } else if (mod.type === 'ext_in') {
          const st = mod.getVisualState();
          ui.extMeterFill.style.width = `${Math.round(st.level * 100)}%`;
          ui.extStatus.textContent = st.status;
          this._portActivityCache.set(`${mod.id}:env_out`, st.level);
        } else if (mod.type === 'master') {
          const st = mod.getVisualState();
          this._lastMasterPeak = st.peak;
          ui.clipLed.classList.toggle('is-clipping', st.clipping);
          ui.vuFill.style.height = `${Math.min(100, Math.round(st.peak * 105))}%`;
          if (st.scopeMode === 'fft') {
            this._drawSpectrum(mod, ui.scopeCanvas, ui.scopeCtx, ui.fftPeaks);
          } else if (st.scopeMode === 'xy') {
            this._drawXyScope(mod, ui.scopeCanvas, ui.scopeCtx);
          } else {
            this._drawOscilloscope(mod, ui.scopeCanvas, ui.scopeCtx);
          }
        }
      }

      // Live Cable Signal-Flow Glow across all patched Gate, CV & Audio cables!
      this.cables.updateSignalGlow((portId) => {
        if (this._portActivityCache.has(portId)) {
          return this._portActivityCache.get(portId);
        }
        return (this._lastMasterPeak || 0) * 0.72;
      });

      // Live WAV recording timer readout
      if (this.engine.isRecording && this.recLabel) {
        const sec = Math.floor(this.engine.getRecordingDurationSec());
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        this.recLabel.textContent = `${mm}:${ss}`;
      }

      requestAnimationFrame(this._visualLoop);
    }

    /** Render geometric circular Euclidean Rhythm ring SVG inside EUCLID & DIV module. */
    _renderEuclidRing(ui, pattern, currentStep) {
      const n = pattern.length || 1;
      const sig = `${pattern.map((b) => (b ? '1' : '0')).join('')}:${currentStep}`;
      if (ui.euclidLastSig === sig) return;
      ui.euclidLastSig = sig;

      const cx = 34, cy = 34, r = 25;
      let html = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`;

      const hitPts = [];
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 - Math.PI * 0.5;
        const x = cx + r * Math.cos(ang);
        const y = cy + r * Math.sin(ang);
        if (pattern[i]) hitPts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      if (hitPts.length >= 2) {
        html += `<polygon points="${hitPts.join(' ')}" fill="rgba(41,182,246,0.12)" stroke="rgba(41,182,246,0.75)" stroke-width="1.2"/>`;
      }

      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 - Math.PI * 0.5;
        const x = cx + r * Math.cos(ang);
        const y = cy + r * Math.sin(ang);
        const isCurr = i === currentStep;
        const isHit = pattern[i];
        const fill = isCurr ? '#ff5252' : (isHit ? '#ffca28' : '#2d3544');
        const rad = isCurr ? 3.5 : (isHit ? 2.8 : 1.7);
        html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad}" fill="${fill}"/>`;
      }
      ui.euclidSvg.innerHTML = html;
    }

    /** Real-time phosphor FFT Spectrum Analyzer renderer. */
    _drawSpectrum(mod, canvas, ctx, peaks) {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#050c09';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(56, 248, 176, 0.09)';
      ctx.lineWidth = 1;
      for (let gy = 1; gy < 4; gy++) {
        const y = (h / 4) * gy;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }

      if (!this.engine.isPowered) {
        ctx.fillStyle = 'rgba(56, 248, 176, 0.42)';
        ctx.font = 'bold 9px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('FFT · POWER OFF', w * 0.5, h * 0.5);
        return;
      }

      const bins = mod.getSpectrumBuffer();
      const numBars = 40;
      const barW = w / numBars;

      for (let i = 0; i < numBars; i++) {
        // Logarithmic bin spacing so bass & mids get musical visual spread
        const binIdx = Math.min(bins.length - 1, Math.floor(Math.pow(i / numBars, 1.65) * (bins.length * 0.72)));
        const val = bins[binIdx] / 255;
        const barH = val * (h - 6);

        peaks[i] = Math.max(barH, (peaks[i] || 0) - 0.85);

        const hue = 155 + (i / numBars) * 125;
        ctx.fillStyle = `hsla(${hue}, 92%, 58%, 0.88)`;
        ctx.fillRect(i * barW + 1, h - barH, Math.max(1.5, barW - 2), barH);

        // Glowing peak-hold cap
        if (peaks[i] > 2) {
          ctx.fillStyle = '#e6fff5';
          ctx.fillRect(i * barW + 1, h - peaks[i] - 1.5, Math.max(1.5, barW - 2), 1.5);
        }
      }
    }

    /** True Stereo Lissajous XY Phase Oscilloscope renderer (Left=X, Right=Y). */
    _drawXyScope(mod, canvas, ctx) {
      const w = canvas.width;
      const h = canvas.height;
      const cx = w * 0.5;
      const cy = h * 0.5;

      ctx.fillStyle = '#050c09';
      ctx.fillRect(0, 0, w, h);

      // Crosshair graticule
      ctx.strokeStyle = 'rgba(56, 248, 176, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, 0); ctx.lineTo(cx, h);
      ctx.moveTo(0, cy); ctx.lineTo(w, cy);
      ctx.stroke();

      if (!this.engine.isPowered) {
        ctx.fillStyle = 'rgba(56, 248, 176, 0.42)';
        ctx.font = 'bold 9px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('XY PHASE · POWER OFF', cx, cy - 5);
        return;
      }

      const { left, right } = mod.getStereoXyBuffers();
      const radius = Math.min(w, h) * 0.45;

      ctx.save();
      ctx.strokeStyle = '#38f8b0';
      ctx.lineWidth = 1.4;
      ctx.shadowColor = 'rgba(56, 248, 176, 0.78)';
      ctx.shadowBlur = 7;
      ctx.beginPath();

      for (let i = 0; i < left.length; i++) {
        const x = cx + DSP.clamp(left[i], -1.1, 1.1) * radius;
        const y = cy - DSP.clamp(right[i], -1.1, 1.1) * radius;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    _renderBipolarLed(ledEl, val) {
      if (!ledEl) return;
      const mag = Math.min(1, Math.abs(val));
      if (!this.engine.isPowered || mag < 0.04) {
        ledEl.style.backgroundColor = '#22262e';
        ledEl.style.boxShadow = 'inset 0 1px 2px rgba(0,0,0,0.8)';
        return;
      }
      if (val >= 0) {
        ledEl.style.backgroundColor = `rgba(56, 248, 176, ${0.25 + mag * 0.75})`;
        ledEl.style.boxShadow = `0 0 ${Math.round(3 + mag * 9)}px rgba(56, 248, 176, ${0.35 + mag * 0.55})`;
      } else {
        ledEl.style.backgroundColor = `rgba(41, 182, 246, ${0.25 + mag * 0.75})`;
        ledEl.style.boxShadow = `0 0 ${Math.round(3 + mag * 9)}px rgba(41, 182, 246, ${0.35 + mag * 0.55})`;
      }
    }

    /** Crisp zero-crossing triggered phosphor CRT oscilloscope renderer. */
    _drawOscilloscope(mod, canvas, ctx) {
      const w = canvas.width;
      const h = canvas.height;
      const midY = h * 0.5;

      // Clear CRT phosphor screen
      ctx.fillStyle = '#050c09';
      ctx.fillRect(0, 0, w, h);

      // Subtle CRT graticule grid
      ctx.strokeStyle = 'rgba(56, 248, 176, 0.11)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = 1; gx < 8; gx++) {
        const x = (w / 8) * gx;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let gy = 1; gy < 4; gy++) {
        const y = (h / 4) * gy;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      // Center zero-volt baseline
      ctx.strokeStyle = 'rgba(56, 248, 176, 0.22)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();

      if (!this.engine.isPowered) {
        ctx.fillStyle = 'rgba(56, 248, 176, 0.42)';
        ctx.font = 'bold 10px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('STANDBY · POWER OFF', w * 0.5, midY - 6);
        return;
      }

      const buf = mod.getWaveformBuffer();
      const len = buf.length;
      const drawSamples = 768;

      // Rising-edge zero-crossing trigger for rock-steady waveform lock
      let triggerIdx = 0;
      const maxSearch = len - drawSamples - 1;
      for (let i = 1; i < maxSearch; i++) {
        if (buf[i - 1] <= 0.0 && buf[i] > 0.0) {
          triggerIdx = i;
          break;
        }
      }

      ctx.save();
      ctx.strokeStyle = '#38f8b0';
      ctx.lineWidth = 1.9;
      ctx.shadowColor = 'rgba(56, 248, 176, 0.72)';
      ctx.shadowBlur = 7;
      ctx.beginPath();

      for (let i = 0; i < drawSamples; i++) {
        const x = (i / (drawSamples - 1)) * w;
        const sample = DSP.clamp(buf[triggerIdx + i], -1.05, 1.05);
        const y = midY - sample * (h * 0.43);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // -------------------------------------------------------------------------
    // Status & Toast Helpers
    // -------------------------------------------------------------------------
    _updateCableCounter() {
      const n = this.engine.getConnections().length;
      this.cableCounterEl.textContent = `${n} ${n === 1 ? 'KABEL' : 'KABEL'}`;
    }

    _setStatus(text) {
      if (this.statusMsgEl) this.statusMsgEl.textContent = text;
    }

    _showToast(message, isError = false) {
      const toast = document.getElementById('toast');
      if (!toast) return;
      toast.textContent = message;
      toast.classList.toggle('is-error', isError);
      toast.classList.add('is-visible');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        toast.classList.remove('is-visible');
      }, 2800);
    }
  }

  // Boot application on DOM ready
  document.addEventListener('DOMContentLoaded', () => {
    Eurorack.app = new RackApp();
  });
})(window);
