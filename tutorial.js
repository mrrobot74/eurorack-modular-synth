'use strict';

/**
 * tutorial.js
 * Interactive Guided Modular Synthesis Patch Tutorial.
 * Highlights target jacks with pulsing beacons, auto-detects user connections,
 * and offers an optional Auto-Patch Step button for hands-on learning.
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});

  const TUTORIAL_LESSONS = [
    {
      id: 'subtractive',
      title: '1. Deine erste Subtraktive Voice',
      basePreset: 'init_clear',
      steps: [
        {
          title: 'Tonhöhe verbinden (1V/Oct Pitch CV)',
          text: 'Ziehe ein Kabel von SEQ-16 [PITCH CV] zu VCO-1 [PITCH CV], damit der Oszillator den Sequencer-Noten folgt.',
          from: 'seq-1:pitch_out',
          to: 'vco-1:pitch_in'
        },
        {
          title: 'Oszillator ins Filter (VCF)',
          text: 'Verbinde VCO-1 [AUDIO OUT] mit MULTIMODE VCF [AUDIO IN], um den hellen Sägezahn-Klang zu formen.',
          from: 'vco-1:audio_out',
          to: 'vcf-1:audio_in'
        },
        {
          title: 'Filter in den Verstärker (VCA)',
          text: 'Patche MULTIMODE VCF [AUDIO OUT] in DUAL VCA [IN 1]. Ohne CV bleibt der VCA still.',
          from: 'vcf-1:audio_out',
          to: 'vca-1:in_a'
        },
        {
          title: 'Rhythmus-Gate an Hüllkurve (ADSR)',
          text: 'Ziehe ein gelbes Gate-Kabel von SEQ-16 [GATE OUT] zu ADSR-1 [GATE IN], um bei jedem Step die Hüllkurve zu starten.',
          from: 'seq-1:gate_out',
          to: 'adsr-1:gate_in'
        },
        {
          title: 'Hüllkurve steuert Lautstärke',
          text: 'Verbinde ADSR-1 [ENV CV] mit DUAL VCA [CV 1] — jetzt formt die Hüllkurve jede einzelne Note dynamisch!',
          from: 'adsr-1:env_out',
          to: 'vca-1:cv_a'
        },
        {
          title: 'Audio zum Master & Oszilloskop',
          text: 'Patche DUAL VCA [OUT 1] in SCOPE & MASTER [MAIN IN]. Starte danach PLAY am Sequencer und genieße deinen eigenen Patch!',
          from: 'vca-1:out_a',
          to: 'master-1:main_in'
        }
      ]
    },
    {
      id: 'wavefold',
      title: '2. West-Coast Wavefolding verstehen',
      basePreset: 'init_clear',
      steps: [
        {
          title: 'Sinus-Welle in den Wavefolder',
          text: 'Stelle VCO-1 auf SIN und verbinde VCO-1 [AUDIO OUT] mit DRIVE & FOLDER [AUDIO IN] (Modus: FOLD).',
          from: 'vco-1:audio_out',
          to: 'folder-1:audio_in'
        },
        {
          title: 'LFO moduliert Faltungstiefe (FOLD CV)',
          text: 'Verbinde DUAL LFO [LFO 1 CV] mit DRIVE & FOLDER [FOLD CV] — der Sinus faltet sich rhythmisch in reiche Obertöne!',
          from: 'lfo-1:out_a',
          to: 'folder-1:fold_cv'
        },
        {
          title: 'Stereo-Raum hinzufügen',
          text: 'Leite DRIVE & FOLDER [AUDIO OUT] in STEREO FX [AUDIO IN] für breites Ping-Pong-Delay & Hall.',
          from: 'folder-1:audio_out',
          to: 'fx-1:audio_in'
        },
        {
          title: 'Live auf dem Oszilloskop betrachten',
          text: 'Patche STEREO FX [STEREO OUT] in SCOPE & MASTER [MAIN IN] und schalte das Scope auf WAVE oder FFT!',
          from: 'fx-1:audio_out',
          to: 'master-1:main_in'
        }
      ]
    },
    {
      id: 'rings_guide',
      title: '3. Generative Polyrhythmen & Physical Modeling',
      basePreset: 'physical_rings',
      steps: [
        {
          title: 'Euklid + Turing + Physical Resonator',
          text: 'Dieser Patch kombiniert EUCLID (7 Hits auf 16 Steps) → TURING (Pentatonik) → RESONATOR (physikalisch gezupfte Saite). Probiere die Modelle STRING, BELL und MARIMBA aus!',
          from: null,
          to: null
        },
        {
          title: 'Dual MATHS & Auto-Panning',
          text: 'DUAL MATHS läuft im selbstschwingenden CYCLE-Modus und moduliert gleichzeitig Vokal-Formanten (SUPER & CHORD), Filter-Cutoff und Stereo-Auto-Panning (LOGIC & PAN)!',
          from: null,
          to: null
        }
      ]
    }
  ];

  class PatchTutorialController {
    constructor(app) {
      this.app = app;
      this.isOpen = false;
      this.lessonIdx = 0;
      this.stepIdx = 0;

      this.el = document.getElementById('tutorial-panel');
      this._buildShell();

      // Auto-advance whenever user patches the requested connection!
      this.app.engine.on('connectionChange', (ev) => {
        if (!this.isOpen || ev.action !== 'connect') return;
        const step = this._currentStep();
        if (!step || !step.from || !step.to) return;
        const c = ev.connection;
        if (
          (c.fromPortId === step.from && c.toPortId === step.to) ||
          (c.fromPortId === step.to && c.toPortId === step.from)
        ) {
          this._advanceAfterComplete();
        }
      });
    }

    _buildShell() {
      if (!this.el) return;
      this.el.innerHTML = `
        <div class="tut-head">
          <div class="tut-tabs" id="tut-tabs"></div>
          <button type="button" class="tut-close" id="tut-close" title="Guide schließen">×</button>
        </div>
        <div class="tut-body">
          <div class="tut-step-meta">
            <span class="tut-badge" id="tut-badge">SCHRITT 1/6</span>
            <strong class="tut-step-title" id="tut-title"></strong>
          </div>
          <p class="tut-step-text" id="tut-text"></p>
        </div>
        <div class="tut-actions">
          <button type="button" class="hw-btn" id="tut-prev">◀ ZURÜCK</button>
          <button type="button" class="hw-btn hw-btn--accent" id="tut-autopatch">⚡ AUTO-PATCH STEP</button>
          <button type="button" class="hw-btn" id="tut-next">WEITER ▶</button>
        </div>
      `;

      const tabs = this.el.querySelector('#tut-tabs');
      TUTORIAL_LESSONS.forEach((lesson, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tut-tab';
        b.textContent = lesson.title;
        b.addEventListener('click', () => this.startLesson(idx));
        tabs.appendChild(b);
      });

      this.el.querySelector('#tut-close').addEventListener('click', () => this.close());
      this.el.querySelector('#tut-prev').addEventListener('click', () => this.prevStep());
      this.el.querySelector('#tut-next').addEventListener('click', () => this.nextStep());
      this.el.querySelector('#tut-autopatch').addEventListener('click', () => this.autoPatchCurrentStep());
    }

    open() {
      this.isOpen = true;
      this.el.classList.add('is-open');
      this.el.setAttribute('aria-hidden', 'false');
      this.startLesson(this.lessonIdx);
    }

    close() {
      this.isOpen = false;
      this.el.classList.remove('is-open');
      this.el.setAttribute('aria-hidden', 'true');
      this.app.cables.setTutorialHighlight([]);
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    startLesson(idx) {
      this.lessonIdx = idx;
      this.stepIdx = 0;
      const lesson = TUTORIAL_LESSONS[idx];
      if (lesson && lesson.basePreset) {
        this.app.loadPreset(lesson.basePreset, { autoStart: this.app.engine.isPowered, silentToast: true });
      }
      this._render();
    }

    _currentLesson() {
      return TUTORIAL_LESSONS[this.lessonIdx];
    }

    _currentStep() {
      const l = this._currentLesson();
      return l ? l.steps[this.stepIdx] : null;
    }

    _advanceAfterComplete() {
      const l = this._currentLesson();
      if (this.stepIdx < l.steps.length - 1) {
        this.stepIdx++;
        this.app._showToast('Perfekt gepatcht! Weiter zum nächsten Schritt.');
        this._render();
      } else {
        this.app.cables.setTutorialHighlight([]);
        this.app._showToast(`Lektion abgeschlossen: ${l.title}!`);
        if (this.app.engine.isPowered) {
          this.app._startAllSequencers();
        }
        this._render(true);
      }
    }

    autoPatchCurrentStep() {
      const step = this._currentStep();
      if (!step || !step.from || !step.to) {
        this.nextStep();
        return;
      }
      const existing = this.app.engine.getConnections().some(
        (c) => c.fromPortId === step.from && c.toPortId === step.to
      );
      if (existing) {
        this._advanceAfterComplete();
      } else {
        this.app.engine.connect(step.from, step.to);
      }
    }

    prevStep() {
      if (this.stepIdx > 0) {
        this.stepIdx--;
        this._render();
      }
    }

    nextStep() {
      const l = this._currentLesson();
      if (this.stepIdx < l.steps.length - 1) {
        this.stepIdx++;
        this._render();
      } else {
        this.close();
      }
    }

    _render(completed = false) {
      if (!this.el) return;
      const lesson = this._currentLesson();
      const step = this._currentStep();
      if (!lesson || !step) return;

      const tabs = this.el.querySelectorAll('.tut-tab');
      tabs.forEach((t, i) => t.classList.toggle('is-active', i === this.lessonIdx));

      this.el.querySelector('#tut-badge').textContent = completed
        ? 'FERTIG ✓'
        : `SCHRITT ${this.stepIdx + 1} / ${lesson.steps.length}`;
      this.el.querySelector('#tut-title').textContent = step.title;
      this.el.querySelector('#tut-text').textContent = step.text;

      const autoBtn = this.el.querySelector('#tut-autopatch');
      autoBtn.style.display = step.from && step.to && !completed ? '' : 'none';

      this.el.querySelector('#tut-prev').disabled = this.stepIdx === 0;
      this.el.querySelector('#tut-next').textContent =
        this.stepIdx === lesson.steps.length - 1 ? 'FERTIG ✓' : 'WEITER ▶';

      if (!completed && step.from && step.to) {
        this.app.cables.setTutorialHighlight([step.from, step.to]);
      } else {
        this.app.cables.setTutorialHighlight([]);
      }
    }
  }

  Eurorack.PatchTutorialController = PatchTutorialController;
})(window);
