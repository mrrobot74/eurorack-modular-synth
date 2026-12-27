'use strict';

/**
 * cables.js
 * SVG Patch Cable Overlay, Catenary Cubic Bézier Physics, Drag-and-Drop Patching,
 * Compatibility Highlighting, Disconnect Handlers & Dynamic Coordinate Sync.
 * Delegates all actual Audio/Gate routing strictly to AudioEngine.
 */
(function (global) {
  const Eurorack = (global.Eurorack = global.Eurorack || {});

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // Authentic Eurorack braided patch cable color palette
  const AUDIO_CABLE_COLORS = [
    '#ef5350', // Crimson Red
    '#29b6f6', // Electric Cyan
    '#66bb6a', // Acid Mint
    '#ab47bc', // Ultraviolet
    '#ff7043', // Tangerine
    '#26c6da', // Teal
    '#ec407a', // Hot Magenta
    '#5c6bc0', // Cobalt
    '#9ccc65'  // Lime
  ];

  const GATE_CABLE_COLORS = [
    '#ffca28', // Eurorack Amber Gold
    '#ffd54f', // Bright Yellow
    '#ffb300'  // Deep Ochre
  ];

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  /** Simple deterministic string hash for subtle natural cable slack variation. */
  function hashStr(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  class PatchCableManager {
    constructor(audioEngine, svgElement, stageElement) {
      this.engine = audioEngine;
      this.svg = svgElement;
      this.stage = stageElement;

      /** @type {Map<string, HTMLElement>} portId -> jack DOM element */
      this.jackElements = new Map();
      /** @type {Map<string, { group: SVGGElement, conn: Object, paths: Object, plugs: Object }>} */
      this.cableViews = new Map();

      this._audioColorIdx = 0;
      this._gateColorIdx = 0;
      this._opacity = 0.92;
      this._signalGlow = true;
      this._updateRaf = null;

      // Active drag state
      this._drag = null;

      // Create layered SVG groups: cables bottom, preview drag cable on top
      this.cablesGroup = createSvgEl('g', { class: 'cables-layer' });
      this.previewGroup = createSvgEl('g', { class: 'preview-layer' });
      this.svg.appendChild(this.cablesGroup);
      this.svg.appendChild(this.previewGroup);

      // Sync automatically with AudioEngine routing events
      this._onEngineConnectionChange = (ev) => {
        if (ev.action === 'connect') {
          this._renderCable(ev.connection);
          this._refreshJackConnectedStates();
        } else if (ev.action === 'disconnect') {
          this._removeCableView(ev.connection.id);
          this._refreshJackConnectedStates();
        }
      };
      this.engine.on('connectionChange', this._onEngineConnectionChange);

      // Bind global pointer handlers for dragging cables
      this._onPointerMove = this._handlePointerMove.bind(this);
      this._onPointerUp = this._handlePointerUp.bind(this);
      this._onResize = () => this.scheduleUpdate();

      global.addEventListener('pointermove', this._onPointerMove);
      global.addEventListener('pointerup', this._onPointerUp);
      global.addEventListener('pointercancel', this._onPointerUp);
      global.addEventListener('resize', this._onResize);

      // Observe rack stage size changes (e.g., adding/removing modules or wrapping rows)
      if (typeof ResizeObserver !== 'undefined') {
        this._resizeObserver = new ResizeObserver(() => this.scheduleUpdate());
        this._resizeObserver.observe(this.stage);
      }

      // Listen for scroll on stage or window
      this.stage.addEventListener('scroll', this._onResize, { passive: true });
      this.setOpacity(this._opacity);
    }

    /** Register a jack DOM element so cables can attach and drag interactions activate. */
    registerJack(portId, jackEl) {
      this.jackElements.set(portId, jackEl);
      jackEl.dataset.portId = portId;

      jackEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return; // Left button starts drag
        e.preventDefault();
        e.stopPropagation();
        this._startDrag(portId, jackEl, e);
      });

      // Right-click disconnects all cables on this jack
      jackEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const removed = this.engine.disconnectPort(portId);
        if (removed > 0) {
          this._flashJack(jackEl);
        }
      });
    }

    unregisterJack(portId) {
      this.jackElements.delete(portId);
    }

    clearAllJackRegistrations() {
      this.jackElements.clear();
    }

    _nextColor(signalType) {
      if (signalType === 'gate') {
        const c = GATE_CABLE_COLORS[this._gateColorIdx % GATE_CABLE_COLORS.length];
        this._gateColorIdx++;
        return c;
      }
      const c = AUDIO_CABLE_COLORS[this._audioColorIdx % AUDIO_CABLE_COLORS.length];
      this._audioColorIdx++;
      return c;
    }

    /** Compute jack center coordinates relative to the SVG overlay. */
    _getJackPoint(portId) {
      const el = this.jackElements.get(portId);
      if (!el || !el.isConnected) return null;
      const svgRect = this.svg.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + rect.width * 0.5 - svgRect.left,
        y: rect.top + rect.height * 0.5 - svgRect.top
      };
    }

    /**
     * Compute realistic cubic Bézier catenary sag path between two coordinates.
     * Simulates natural gravity droop of braided 3.5mm Eurorack cables.
     */
    _computeBezierPath(x1, y1, x2, y2, seedKey = 'preview') {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy);

      const h = hashStr(seedKey);
      const slackJitter = ((h % 31) - 12); // -12..+18 px subtle variety
      const baseSag = Math.min(250, 38 + dist * 0.26 + Math.abs(dy) * 0.1 + slackJitter);

      // Prevent collapsed straight line when patching two vertically aligned jacks
      const verticalBow = Math.abs(dx) < 28 ? ((h % 2 === 0 ? 1 : -1) * (18 + (h % 14))) : 0;

      const cx1 = x1 + dx * 0.25 + verticalBow;
      const cy1 = y1 + baseSag * 0.72 + Math.max(0, y2 - y1) * 0.24;

      const cx2 = x2 - dx * 0.25 + verticalBow;
      const cy2 = y2 + baseSag * 0.72 + Math.max(0, y1 - y2) * 0.24;

      return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    }

    _syncSvgDimensions() {
      const w = this.stage.scrollWidth || this.stage.clientWidth;
      const h = this.stage.scrollHeight || this.stage.clientHeight;
      this.svg.setAttribute('width', String(w));
      this.svg.setAttribute('height', String(h));
      this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }

    /** Render a persistent SVG cable group for a connection. */
    _renderCable(conn) {
      if (this.cableViews.has(conn.id)) {
        this._updateSingleCable(conn.id);
        return;
      }

      if (!conn.color) {
        conn.color = this._nextColor(conn.signalType);
      }
      const isGate = conn.signalType === 'gate';

      const group = createSvgEl('g', {
        class: `patch-cable ${isGate ? 'patch-cable--gate' : 'patch-cable--audio'}`,
        'data-cable-id': conn.id
      });

      const titleEl = createSvgEl('title');
      const fromPort = this.engine.ports.get(conn.fromPortId);
      const toPort = this.engine.ports.get(conn.toPortId);
      const desc = fromPort && toPort
        ? `${fromPort.label} → ${toPort.label} (Klick zum Trennen)`
        : 'Klick zum Trennen';
      titleEl.textContent = desc;
      group.appendChild(titleEl);

      // 1. Wide invisible hit path for effortless click-to-unplug
      const hitPath = createSvgEl('path', { class: 'cable-hit' });

      // 2. Drop shadow path
      const shadowPath = createSvgEl('path', { class: 'cable-shadow' });

      // 3. Dark border casing for contrast on dark panels
      const outlinePath = createSvgEl('path', { class: 'cable-outline' });

      // 4. Main colored cable body
      const mainPath = createSvgEl('path', {
        class: 'cable-body',
        stroke: conn.color
      });

      // 5. Specular tubular highlight (dashed for Gate/Trigger visual distinction)
      const sheenPath = createSvgEl('path', {
        class: isGate ? 'cable-sheen cable-sheen--gate' : 'cable-sheen'
      });

      // 6. 3.5mm Plug boots at both ends
      const plugFrom = this._createPlugGraphic(conn.color);
      const plugTo = this._createPlugGraphic(conn.color);

      group.appendChild(shadowPath);
      group.appendChild(outlinePath);
      group.appendChild(mainPath);
      group.appendChild(sheenPath);
      group.appendChild(plugFrom.group);
      group.appendChild(plugTo.group);
      group.appendChild(hitPath);

      // Single click cleanly disconnects both visually and in Web Audio Graph
      hitPath.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.engine.disconnect(conn.id);
      });

      hitPath.addEventListener('pointerenter', () => group.classList.add('is-hovered'));
      hitPath.addEventListener('pointerleave', () => group.classList.remove('is-hovered'));

      this.cablesGroup.appendChild(group);

      this.cableViews.set(conn.id, {
        group,
        conn,
        paths: { hitPath, shadowPath, outlinePath, mainPath, sheenPath },
        plugs: { plugFrom, plugTo }
      });

      this._syncSvgDimensions();
      this._updateSingleCable(conn.id);
    }

    _createPlugGraphic(color) {
      const g = createSvgEl('g', { class: 'cable-plug' });
      const outer = createSvgEl('circle', { r: '7.5', fill: '#12151a', stroke: color, 'stroke-width': '2.4' });
      const inner = createSvgEl('circle', { r: '3.2', fill: color });
      const glint = createSvgEl('circle', { r: '1.2', cx: '-1.5', cy: '-1.5', fill: 'rgba(255,255,255,0.65)' });
      g.appendChild(outer);
      g.appendChild(inner);
      g.appendChild(glint);
      return { group: g };
    }

    _removeCableView(cableId) {
      const view = this.cableViews.get(cableId);
      if (!view) return;
      view.group.remove();
      this.cableViews.delete(cableId);
    }

    _updateSingleCable(cableId) {
      const view = this.cableViews.get(cableId);
      if (!view) return;
      const p1 = this._getJackPoint(view.conn.fromPortId);
      const p2 = this._getJackPoint(view.conn.toPortId);
      if (!p1 || !p2) return;

      const d = this._computeBezierPath(p1.x, p1.y, p2.x, p2.y, cableId);
      const { hitPath, shadowPath, outlinePath, mainPath, sheenPath } = view.paths;
      hitPath.setAttribute('d', d);
      shadowPath.setAttribute('d', d);
      outlinePath.setAttribute('d', d);
      mainPath.setAttribute('d', d);
      sheenPath.setAttribute('d', d);

      view.plugs.plugFrom.group.setAttribute('transform', `translate(${p1.x.toFixed(1)}, ${p1.y.toFixed(1)})`);
      view.plugs.plugTo.group.setAttribute('transform', `translate(${p2.x.toFixed(1)}, ${p2.y.toFixed(1)})`);
    }

    /** Recalculate all SVG cable coordinates (call on resize, scroll, or module drag-reorder). */
    updateAllCables() {
      this._syncSvgDimensions();
      for (const cableId of this.cableViews.keys()) {
        this._updateSingleCable(cableId);
      }
    }

    scheduleUpdate() {
      if (this._updateRaf !== null) return;
      this._updateRaf = requestAnimationFrame(() => {
        this._updateRaf = null;
        this.updateAllCables();
      });
    }

    // -------------------------------------------------------------------------
    // Drag-and-Drop Patch Creation
    // -------------------------------------------------------------------------
    _startDrag(portId, jackEl, pointerEvent) {
      const port = this.engine.ports.get(portId);
      if (!port) return;

      this._syncSvgDimensions();
      const startPt = this._getJackPoint(portId);
      if (!startPt) return;

      const color = port.signalType === 'gate'
        ? GATE_CABLE_COLORS[this._gateColorIdx % GATE_CABLE_COLORS.length]
        : AUDIO_CABLE_COLORS[this._audioColorIdx % AUDIO_CABLE_COLORS.length];

      const shadowPath = createSvgEl('path', { class: 'cable-shadow' });
      const previewPath = createSvgEl('path', {
        class: `cable-body cable-preview ${port.signalType === 'gate' ? 'cable-preview--gate' : ''}`,
        stroke: color
      });
      const startPlug = this._createPlugGraphic(color);
      startPlug.group.setAttribute('transform', `translate(${startPt.x.toFixed(1)}, ${startPt.y.toFixed(1)})`);
      const endPlug = this._createPlugGraphic(color);

      this.previewGroup.innerHTML = '';
      this.previewGroup.appendChild(shadowPath);
      this.previewGroup.appendChild(previewPath);
      this.previewGroup.appendChild(startPlug.group);
      this.previewGroup.appendChild(endPlug.group);

      this._drag = {
        startPortId: portId,
        startPt,
        color,
        shadowPath,
        previewPath,
        endPlug,
        hoveredPortId: null
      };

      jackEl.classList.add('jack-dragging-source');
      document.body.classList.add('is-patching');

      // Highlight compatible targets and dim incompatible jacks
      for (const [candId, candEl] of this.jackElements.entries()) {
        if (candId === portId) continue;
        const check = this.engine.validateConnection(portId, candId);
        if (check.valid) {
          candEl.classList.add('jack-compatible');
        } else {
          candEl.classList.add('jack-incompatible');
        }
      }

      this._handlePointerMove(pointerEvent);
    }

    _handlePointerMove(e) {
      if (!this._drag) return;

      const svgRect = this.svg.getBoundingClientRect();
      let targetX = e.clientX - svgRect.left;
      let targetY = e.clientY - svgRect.top;

      // Detect jack under pointer (or within magnetic snap radius)
      const hitPortId = this._findCompatibleJackNear(e.clientX, e.clientY, this._drag.startPortId);

      if (this._drag.hoveredPortId && this._drag.hoveredPortId !== hitPortId) {
        const prevEl = this.jackElements.get(this._drag.hoveredPortId);
        if (prevEl) prevEl.classList.remove('jack-snap-target');
      }

      this._drag.hoveredPortId = hitPortId;
      if (hitPortId) {
        const snapEl = this.jackElements.get(hitPortId);
        if (snapEl) snapEl.classList.add('jack-snap-target');
        const snapPt = this._getJackPoint(hitPortId);
        if (snapPt) {
          targetX = snapPt.x;
          targetY = snapPt.y;
        }
      }

      const d = this._computeBezierPath(
        this._drag.startPt.x,
        this._drag.startPt.y,
        targetX,
        targetY,
        'drag_preview'
      );
      this._drag.shadowPath.setAttribute('d', d);
      this._drag.previewPath.setAttribute('d', d);
      this._drag.endPlug.group.setAttribute('transform', `translate(${targetX.toFixed(1)}, ${targetY.toFixed(1)})`);
    }

    _handlePointerUp(e) {
      if (!this._drag) return;

      const { startPortId, color } = this._drag;
      const targetPortId = this._drag.hoveredPortId || this._findCompatibleJackNear(e.clientX, e.clientY, startPortId);

      this._cleanupDragVisuals();

      if (targetPortId) {
        const port = this.engine.ports.get(startPortId);
        if (port && port.signalType === 'gate') this._gateColorIdx++;
        else this._audioColorIdx++;
        this.engine.connect(startPortId, targetPortId, { color });
      }
    }

    _findCompatibleJackNear(clientX, clientY, startPortId) {
      let bestId = null;
      let bestDist = 26; // Magnetic snap radius in px

      for (const [portId, el] of this.jackElements.entries()) {
        if (portId === startPortId || !el.isConnected) continue;
        if (!el.classList.contains('jack-compatible')) continue;
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const dist = Math.hypot(clientX - cx, clientY - cy);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = portId;
        }
      }
      return bestId;
    }

    _cleanupDragVisuals() {
      this._drag = null;
      this.previewGroup.innerHTML = '';
      document.body.classList.remove('is-patching');

      for (const el of this.jackElements.values()) {
        el.classList.remove(
          'jack-dragging-source',
          'jack-compatible',
          'jack-incompatible',
          'jack-snap-target'
        );
      }
    }

    _refreshJackConnectedStates() {
      const connectedPorts = new Set();
      for (const conn of this.engine.connections.values()) {
        connectedPorts.add(conn.fromPortId);
        connectedPorts.add(conn.toPortId);
      }
      for (const [portId, el] of this.jackElements.entries()) {
        el.classList.toggle('jack-connected', connectedPorts.has(portId));
      }
    }

    _flashJack(el) {
      el.classList.add('jack-unplug-flash');
      setTimeout(() => el.classList.remove('jack-unplug-flash'), 260);
    }

    /** Set visual cable opacity (0..1); below 0.08 cables become click-through for easy knob access. */
    setOpacity(val) {
      this._opacity = Math.min(1, Math.max(0, val));
      this.cablesGroup.style.opacity = String(this._opacity);
      this.cablesGroup.classList.toggle('cables-passthrough', this._opacity < 0.08);
    }

    getOpacity() {
      return this._opacity;
    }

    /** Enable/disable live cable signal-flow glow animation. */
    setSignalGlow(enabled) {
      this._signalGlow = Boolean(enabled);
      if (!this._signalGlow) {
        for (const view of this.cableViews.values()) {
          view.group.classList.remove('is-signal-hot');
          view.paths.sheenPath.style.opacity = '';
          view.paths.mainPath.style.filter = '';
        }
      }
    }

    getSignalGlow() {
      return this._signalGlow;
    }

    /**
     * Animate cable sheen & brightness from live Gate triggers and CV/Audio levels.
     * Called once per animation frame; lightweight O(cables) with zero DOM creation.
     */
    updateSignalGlow(resolveAudioActivity) {
      if (!this._signalGlow || !this.engine.isPowered) return;
      for (const view of this.cableViews.values()) {
        const { conn, group, paths } = view;
        let energy = 0;
        if (conn.signalType === 'gate') {
          energy = this.engine.gateBus.getPortActivity(conn.fromPortId);
        } else if (typeof resolveAudioActivity === 'function') {
          energy = resolveAudioActivity(conn.fromPortId) || 0;
        }
        const hot = energy > 0.14;
        group.classList.toggle('is-signal-hot', hot);
        if (hot) {
          const boost = Math.min(1, energy);
          paths.sheenPath.style.opacity = String((0.35 + boost * 0.65).toFixed(2));
          paths.mainPath.style.filter = `brightness(${(1.0 + boost * 0.45).toFixed(2)})`;
        } else {
          paths.sheenPath.style.opacity = '';
          paths.mainPath.style.filter = '';
        }
      }
    }

    /** Highlight two specific ports with glowing guide beacons for the Interactive Patch Tutorial. */
    setTutorialHighlight(portIds = []) {
      const set = new Set(portIds);
      for (const [portId, el] of this.jackElements.entries()) {
        el.classList.toggle('jack-tutorial-beacon', set.has(portId));
      }
    }

    /** Sync SVG views from scratch after rack rebuild / preset load. */
    rebuildAllViews() {
      this.cablesGroup.innerHTML = '';
      this.cableViews.clear();
      this._syncSvgDimensions();
      for (const conn of this.engine.getConnections()) {
        this._renderCable(conn);
      }
      this._refreshJackConnectedStates();
    }

    destroy() {
      this.engine.off('connectionChange', this._onEngineConnectionChange);
      global.removeEventListener('pointermove', this._onPointerMove);
      global.removeEventListener('pointerup', this._onPointerUp);
      global.removeEventListener('pointercancel', this._onPointerUp);
      global.removeEventListener('resize', this._onResize);
      if (this._resizeObserver) this._resizeObserver.disconnect();
    }
  }

  Eurorack.PatchCableManager = PatchCableManager;
})(window);
