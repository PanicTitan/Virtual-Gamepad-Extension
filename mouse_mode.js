/**
 * mouse_mode.js — Keyboard + Mouse Controller
 *
 * Inspired by virtual-gamepad-lib by KW-M:
 *   {@link https://github.com/KW-M/virtual-gamepad-lib}
 *
 *
 * HUD click-through:
 *   Title bar (#t) is the only pointer-interactive zone.
 *   Body (#b) is pointer-events:none so clicks pass through to the game.
 *
 * @module mouse_mode
 */
(function () {
    if (window.__vgpad_mouse_mode) return;
    window.__vgpad_mouse_mode = true;

    // -- Mouse / joystick settings ------------------------------------------------
    /** @type {{ speedMax:number, moveLerp:number, momentumDecay:number, deadZone:number, circularClamp:boolean }} */
    let ms = { speedMax: 10, moveLerp: 0.75, momentumDecay: 0.85, deadZone: 0.03, circularClamp: true };

    /**
     * Piecewise control-point curve for RS sensitivity.
     * Each point {x, y} maps input magnitude → output magnitude, both in [0,1].
     * Points must be sorted by x ascending.  At least two points required.
     * Default = linear (identity).
     * @type {Array<{x:number, y:number}>}
     */
    let curvePoints = [{ x: 0, y: 0 }, { x: 1, y: 1 }];

    // -- Runtime state -------------------------------------------------------------
    const keys = new Set();
    let rsX = 0, rsY = 0, lsX = 0, lsY = 0, rawDX = 0, rawDY = 0;
    let rafId = null, pointerLocked = false, removed = false, hudDisposed = false;

    // -- Default key bindings ------------------------------------------------------
    let bindings = {
        keyboard: { ' ': 0, 'q': 1, 'r': 2, 'f': 3, 'control': 4, 'g': 5, 'tab': 8, 'm': 9, 'shift': 10, 'z': 12, 'x': 13, 'c': 14, 'v': 15, 'b': 16 },
        mouse: { 2: 'lt', 0: 'rt', 1: 11 },
    };

    // -- Sensitivity curve (piecewise Hermite interpolation) -----------------------
    /**
     * Interpolate the user-defined piecewise curve at a given input x.
     *
     * Uses monotone Fritsch–Carlson tangents so the curve is always smooth and
     * never overshoots between control points (important for aiming stability).
     *
     * @param {number} x - Input magnitude in [0, 1]
     * @returns {number} Output magnitude in [0, 1]
     */
    function interpCurve(x) {
        const pts = curvePoints;
        if (pts.length < 2) return x;

        // Clamp to edges
        if (x <= pts[0].x) return pts[0].y;
        if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].y;

        // Find the segment containing x
        let i = 0;
        while (i < pts.length - 2 && pts[i + 1].x < x) i++;

        const p0 = pts[i], p1 = pts[i + 1];
        const t = (x - p0.x) / (p1.x - p0.x);   // local parameter [0,1]

        // Compute chord slopes for the segment and its neighbours
        const d = (p1.y - p0.y) / (p1.x - p0.x);

        // Tangents: average of neighbour chords (Catmull-Rom style), clamped
        const m0 = i > 0
            ? Math.min(Math.max(0, (p1.y - pts[i - 1].y) / (p1.x - pts[i - 1].x) * 0.5 + d * 0.5), 3 * Math.abs(d)) * Math.sign(d)
            : d;
        const m1 = i < pts.length - 2
            ? Math.min(Math.max(0, (pts[i + 2].y - p0.y) / (pts[i + 2].x - p0.x) * 0.5 + d * 0.5), 3 * Math.abs(d)) * Math.sign(d)
            : d;

        // Hermite basis functions
        const h00 = 2 * t * t * t - 3 * t * t + 1;
        const h10 = t * t * t - 2 * t * t + t;
        const h01 = -2 * t * t * t + 3 * t * t;
        const h11 = t * t * t - t * t;
        const len = p1.x - p0.x;

        return Math.max(0, Math.min(1, h00 * p0.y + h10 * len * m0 + h01 * p1.y + h11 * len * m1));
    }

    /**
     * Apply the sensitivity curve to a raw signed axis value.
     * Preserves sign; curve only maps magnitude.
     * @param {number} v - Raw value in [-1, 1]
     * @returns {number} Curved value in [-1, 1]
     */
    function applyCurve(v) {
        const sign = v < 0 ? -1 : 1;
        return sign * interpCurve(Math.abs(v));
    }

    // -- postMessage helper --------------------------------------------------------
    /** @param {object} p */
    function ctrl(p) { window.postMessage({ type: 'VGPAD_CONTROL', payload: p }, '*'); }

    // -- Left-stick from WASD ------------------------------------------------------
    function updateLS() {
        let x = 0, y = 0;
        if (keys.has('a')) x -= 1; if (keys.has('d')) x += 1;
        if (keys.has('w')) y -= 1; if (keys.has('s')) y += 1;
        if (x && y) { x *= 0.7071; y *= 0.7071; }
        if (x !== lsX || y !== lsY) {
            lsX = x; lsY = y;
            ctrl({ axis: 0, value: lsX }); ctrl({ axis: 1, value: lsY });
        }
    }

    // -- Tick: momentum-velocity RS model -----------------------------------------
    /**
     * Each animation frame:
     *  - If mouse moved → lerp RS toward clamped delta / speedMax
     *  - If mouse stopped → decay RS toward zero (momentum glide)
     *  - Dead-zone snap THEN curve, in that order
     */
    function tick() {
        if (removed) return;
        if (rawDX !== 0 || rawDY !== 0) {
            rsX = rsX * (1 - ms.moveLerp) + Math.max(-1, Math.min(1, rawDX / ms.speedMax)) * ms.moveLerp;
            rsY = rsY * (1 - ms.moveLerp) + Math.max(-1, Math.min(1, rawDY / ms.speedMax)) * ms.moveLerp;
        } else {
            rsX *= ms.momentumDecay;
            rsY *= ms.momentumDecay;
        }

        // -- Circular clamp: keep RS inside the unit circle, matching real hardware ─
        // Real joysticks physically cannot go past magnitude 1 diagonally, so
        // (1, 1) is impossible on a real pad — only (0.707, 0.707) is the corner.
        if (ms.circularClamp) {
            const mag = Math.hypot(rsX, rsY);
            if (mag > 1) { rsX /= mag; rsY /= mag; }
        }

        if (Math.abs(rsX) < ms.deadZone) rsX = 0;
        if (Math.abs(rsY) < ms.deadZone) rsY = 0;
        ctrl({ axis: 2, value: applyCurve(rsX) });
        ctrl({ axis: 3, value: applyCurve(rsY) });
        rawDX = 0; rawDY = 0;
        updateHUD();
        rafId = requestAnimationFrame(tick);
    }

    // -- Pointer lock & Mouse move -------------------------------------------------
    function requestLock() {
        if (!pointerLocked) document.documentElement.requestPointerLock().catch(() => { });
    }

    function onPointerLockChange() {
        pointerLocked = !!document.pointerLockElement; updateHUD();
    }
    document.addEventListener('pointerlockchange', onPointerLockChange);

    function onMouseMove(e) {
        if (!pointerLocked || removed) return; rawDX += e.movementX; rawDY += e.movementY;
    }
    document.addEventListener('mousemove', onMouseMove);

    // -- HUD title-bar hit test ----------------------------------------------------
    /** Check if an event originated from inside the HUD title bar. */
    function isHudTitle(e) {
        try { return e.composedPath().some(el => el === hudHost); } catch { return false; }
    }

    // -- Mouse button handling ------------------------------------------------------
    function onMouseDown(e) {
        if (removed || isHudTitle(e)) return;
        const b = bindings.mouse[e.button];
        if (b !== undefined) {
            e.preventDefault();
            if (b === 'rt') ctrl({ trigger: 7, value: 1 });
            else if (b === 'lt') ctrl({ trigger: 6, value: 1 });
            else ctrl({ button: b, pressed: true });
        }
        requestLock();
    }
    document.addEventListener('mousedown', onMouseDown, true);

    function onMouseUp(e) {
        if (removed || isHudTitle(e)) return;
        const b = bindings.mouse[e.button]; if (b === undefined) return;
        if (b === 'rt') ctrl({ trigger: 7, value: 0 });
        else if (b === 'lt') ctrl({ trigger: 6, value: 0 });
        else ctrl({ button: b, pressed: false });
    }
    document.addEventListener('mouseup', onMouseUp, true);

    function onContextMenu(e) {
        if (!removed && !isHudTitle(e)) e.preventDefault();
    }
    document.addEventListener('contextmenu', onContextMenu, true);

    // -- Keyboard ------------------------------------------------------------------
    function onKeyDown(e) {
        if (removed) return;
        const k = e.key.toLowerCase();
        if (k === 'escape') { cleanup(); window.postMessage({ type: 'VGPAD_MOUSE_REMOVE' }, '*'); return; }
        if (k === '`') { toggleHUD(); return; }
        if (['w', 'a', 's', 'd'].includes(k)) { keys.add(k); updateLS(); return; }
        if (['tab', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
        const idx = bindings.keyboard[k];
        if (idx !== undefined && !keys.has(k)) { keys.add(k); ctrl({ button: idx, pressed: true }); }
    }
    document.addEventListener('keydown', onKeyDown, true);

    function onKeyUp(e) {
        if (removed) return;
        const k = e.key.toLowerCase(); keys.delete(k);
        if (['w', 'a', 's', 'd'].includes(k)) { updateLS(); return; }
        const idx = bindings.keyboard[k];
        if (idx !== undefined) ctrl({ button: idx, pressed: false });
    }
    document.addEventListener('keyup', onKeyUp, true);

    // -- HUD element ----------------------------------------------------------------
    const hudHost = document.createElement('div');
    hudHost.id = '__vgpad_mouse_hud';
    Object.assign(hudHost.style, {
        position: 'fixed', zIndex: '2147483647',
        top: '16px', left: '50%', transform: 'translateX(-50%)',
        pointerEvents: 'none',
    });
    document.body.appendChild(hudHost);

    // Resolve the initial centered position to pixel values
    requestAnimationFrame(() => {
        const r = hudHost.getBoundingClientRect();
        hudHost.style.left = Math.round(r.left) + 'px';
        hudHost.style.transform = 'none';
    });

    const hudShadow = hudHost.attachShadow({ mode: 'open' });

    hudShadow.innerHTML = `
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Share+Tech+Mono&display=swap');
      *{box-sizing:border-box;margin:0;padding:0}:host{all:initial}
      #h{
        pointer-events:none;
        background:rgba(8,10,14,.93);
        border:1px solid rgba(0,229,255,.22);
        border-radius:8px;
        backdrop-filter:blur(14px);
        font-family:'Share Tech Mono',monospace;
        font-size:10px;color:#5a7a8a;
        min-width:270px;max-width:92vw;overflow:hidden;
      }
      #h.hidden{display:none}
      /* -- Title bar: ONLY interactive zone -- */
      #t{
        pointer-events:all;
        display:flex;align-items:center;justify-content:space-between;
        padding:5px 10px 4px;
        background:rgba(0,229,255,.06);
        border-bottom:1px solid rgba(0,229,255,.1);
        cursor:grab;user-select:none;
      }
      #t:active{cursor:grabbing}
      .tl{color:#00e5ff;letter-spacing:2px;font-size:9px;text-transform:uppercase}
      .tr{display:flex;gap:7px;align-items:center}
      #ls{font-size:8px;letter-spacing:1px;color:#f59e0b}
      #ls.ok{color:#00ff88}
      .hint{color:#2a4050;font-size:8px}
      .hx{pointer-events:all;background:none;border:none;cursor:pointer;padding:0 3px;color:rgba(255,255,255,.3);font-size:13px;line-height:1;transition:color .15s}
      .hx:hover{color:#ff3a6e}
      /* -- Body: pointer-events none so clicks go through to the game -- */
      #b{pointer-events:none;padding:6px 10px 8px;display:flex;gap:12px;align-items:flex-start}

      /* -- Left column: key grid -- */
      .grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:2px}
      .krow{display:flex;gap:4px;align-items:center}
      .k{background:rgba(0,229,255,.07);border:1px solid rgba(0,229,255,.18);border-radius:3px;padding:1px 4px;color:#00e5ff;font-size:8px;white-space:nowrap}
      .k.on{background:rgba(0,229,255,.28);color:#fff;border-color:rgba(0,229,255,.7)}
      .lb{color:#3a5060;font-size:8px}

      /* -- Right column: stick visualisers -- */
      .sticks{display:flex;flex-direction:column;gap:8px;flex-shrink:0}
      .sv-wrap{display:flex;flex-direction:column;align-items:center;gap:2px}
      .sv-lbl{font-size:7px;letter-spacing:1.5px;color:#2a4050;text-transform:uppercase}
      .sv-canvas{width:52px;height:52px;display:block}

      /* -- Tip row: shows dead-zone (low) and max-output (high) -- */
      .sv-tips{display:flex;justify-content:space-between;width:52px;margin-top:1px}
      .tip-lo{font-size:7px;color:rgba(245,158,11,.6)} /* dead zone edge */
      .tip-hi{font-size:7px;color:rgba(0,229,255,.6)}  /* curve output at 1.0 */
    </style>
    <div id="h">
      <div id="t">
        <span class="tl">⬡ KB+MOUSE</span>
        <div class="tr">
          <span id="ls">CLICK TO LOCK</span>
          <span class="hint">[~]</span>
          <button class="hx" id="hx">✕</button>
        </div>
      </div>
      <div id="b">
        <div class="grid" id="grid"></div>
        <div class="sticks">
          <!-- LS circle -->
          <div class="sv-wrap">
            <span class="sv-lbl">LS</span>
            <canvas class="sv-canvas" id="cv-ls" width="52" height="52"></canvas>
            <div class="sv-tips">
              <span class="tip-lo" id="ls-lo">DZ·0.03</span>
              <span class="tip-hi" id="ls-hi">MAX·1.0</span>
            </div>
          </div>
          <!-- RS circle -->
          <div class="sv-wrap">
            <span class="sv-lbl">RS</span>
            <canvas class="sv-canvas" id="cv-rs" width="52" height="52"></canvas>
            <div class="sv-tips">
              <span class="tip-lo" id="rs-lo">DZ·0.03</span>
              <span class="tip-hi" id="rs-hi">CRV·1.0</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

    const hudEl = hudShadow.getElementById('h');
    const lsEl = hudShadow.getElementById('ls');
    const cvLS = hudShadow.getElementById('cv-ls');
    const cvRS = hudShadow.getElementById('cv-rs');
    const ctxLS = cvLS?.getContext('2d');
    const ctxRS = cvRS?.getContext('2d');

    // Close button
    hudShadow.getElementById('hx').addEventListener('click', () => {
        hudDisposed = true; hudEl.classList.add('hidden');
    });

    // -- HUD clamping & drag --------------------------------------------------------
    function clampHud() {
        const hw = hudEl.offsetWidth || 270, hh = hudEl.offsetHeight || 120;
        const x = Math.max(0, Math.min(window.innerWidth - hw, parseFloat(hudHost.style.left) || 0));
        const y = Math.max(0, Math.min(window.innerHeight - hh, parseFloat(hudHost.style.top) || 0));
        hudHost.style.left = x + 'px'; hudHost.style.top = y + 'px';
    }
    window.addEventListener('resize', clampHud);

    let drag = false, dox = 0, doy = 0;
    const titleEl = hudShadow.getElementById('t');
    titleEl.addEventListener('pointerdown', (e) => {
        if (e.target.id === 'hx') return;
        drag = true;
        const r = hudHost.getBoundingClientRect();
        hudHost.style.transform = 'none'; hudHost.style.left = r.left + 'px'; hudHost.style.top = r.top + 'px';
        dox = e.clientX - r.left; doy = e.clientY - r.top;
        titleEl.setPointerCapture(e.pointerId); e.preventDefault();
    });
    titleEl.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const hw = hudEl.offsetWidth || 270, hh = hudEl.offsetHeight || 120;
        hudHost.style.left = Math.max(0, Math.min(window.innerWidth - hw, e.clientX - dox)) + 'px';
        hudHost.style.top = Math.max(0, Math.min(window.innerHeight - hh, e.clientY - doy)) + 'px';
    });
    titleEl.addEventListener('pointerup', () => { drag = false; });
    titleEl.addEventListener('pointercancel', () => { drag = false; });

    // -- HUD toggle -----------------------------------------------------------------
    let hudVis = true;
    function toggleHUD() {
        if (hudDisposed) return;
        hudVis = !hudVis; hudEl.classList.toggle('hidden', !hudVis);
    }

    // -- Stick dead-zone visualiser -------------------------------------------------
    /**
     * Draw a single stick position on a 52×52 canvas.
     *
     * Layers (back to front):
     *   1. Outer ring (track boundary)
     *   2. Dead-zone ring (orange) — snap-to-zero radius
     *   3. Crosshair lines
     *   4. Live position dot — cyan normally, orange when inside dead zone
     *
     * @param {CanvasRenderingContext2D} ctx
     * @param {number} x   - Signed axis X in [-1, 1]
     * @param {number} y   - Signed axis Y in [-1, 1]
     * @param {number} dz  - Dead-zone radius in [0, 1]
     */
    function drawStick(ctx, x, y, dz) {
        if (!ctx) return;
        const W = 52, H = 52, cx = W / 2, cy = H / 2, r = 22;
        ctx.clearRect(0, 0, W, H);

        // Background fill
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fill();

        // Outer ring
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0,229,255,0.15)'; ctx.lineWidth = 1; ctx.stroke();

        // Dead-zone ring
        if (dz > 0.005) {
            ctx.beginPath(); ctx.arc(cx, cy, r * dz, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(245,158,11,0.4)'; ctx.lineWidth = 1; ctx.stroke();
        }

        // Crosshair
        ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.stroke();

        // Position dot
        const px = cx + x * r, py = cy + y * r;
        const inDz = Math.hypot(x, y) < dz;
        ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = inDz ? 'rgba(245,158,11,0.8)' : '#00e5ff';
        ctx.fill();
    }

    // -- Tip labels ----------------------------------------------------------------
    /**
     * Update the high/low tip labels below each stick visualiser.
     * LS tips: dead-zone edge only (no curve applied to LS).
     * RS tips: dead-zone edge (lo) and curve output at 1.0 (hi).
     */
    function updateTips() {
        const dzFmt = ms.deadZone.toFixed(2);
        const curveMax = applyCurve(1).toFixed(2);

        const lsLo = hudShadow.getElementById('ls-lo');
        const lsHi = hudShadow.getElementById('ls-hi');
        const rsLo = hudShadow.getElementById('rs-lo');
        const rsHi = hudShadow.getElementById('rs-hi');

        if (lsLo) lsLo.textContent = `DZ·${dzFmt}`;
        if (lsHi) lsHi.textContent = `MAX·1.0`;
        if (rsLo) rsLo.textContent = `DZ·${dzFmt}`;
        if (rsHi) rsHi.textContent = `CRV·${curveMax}`;
    }

    // -- Key grid rebuild ----------------------------------------------------------
    const BTN_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Sel', 'Sta', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'Hm'];

    function prettyKey(k) {
        const MAP = { ' ': 'Spc', 'arrowup': '↑', 'arrowdown': '↓', 'arrowleft': '←', 'arrowright': '→', 'shift': 'Sft', 'control': 'Ctl', 'enter': 'Ent', 'tab': 'Tab' };
        return MAP[k] || k.toUpperCase().slice(0, 4);
    }
    function prettyMouse(b) { return { 0: 'LMB', 1: 'MMB', 2: 'RMB' }[b] || `M${b}`; }

    function rebuildGrid() {
        const g = hudShadow.getElementById('grid'); if (!g) return; g.innerHTML = '';
        // Fixed entries
        [['WASD', 'LS'], ['Mouse', 'RS'], ['ESC', 'Exit']].forEach(([k, l]) => {
            const r = document.createElement('div'); r.className = 'krow';
            r.innerHTML = `<span class="k">${k}</span><span class="lb">${l}</span>`; g.appendChild(r);
        });
        // Dynamic bindings
        for (let i = 0; i < BTN_NAMES.length; i++) {
            let lbl = '—';
            for (const [k, v] of Object.entries(bindings.keyboard)) { if (v === i) { lbl = prettyKey(k); break; } }
            for (const [b, v] of Object.entries(bindings.mouse)) { if ((v === 'lt' ? 6 : v === 'rt' ? 7 : v) === i) { lbl = prettyMouse(Number(b)); break; } }
            const r = document.createElement('div'); r.className = 'krow';
            r.innerHTML = `<span class="k" id="hk${i}">${lbl}</span><span class="lb">${BTN_NAMES[i]}</span>`;
            g.appendChild(r);
        }
    }
    rebuildGrid();

    // -- HUD frame update -----------------------------------------------------------
    function updateHUD() {
        if (hudDisposed || !hudVis) return;
        lsEl.textContent = pointerLocked ? 'LOCKED ✓' : 'CLICK TO LOCK';
        lsEl.className = pointerLocked ? 'ok' : '';
        drawStick(ctxLS, lsX, lsY, ms.deadZone);
        drawStick(ctxRS, rsX, rsY, ms.deadZone);
        updateTips();
        // Highlight active keys in the grid
        for (const [k, i] of Object.entries(bindings.keyboard)) {
            const el = hudShadow.getElementById(`hk${i}`);
            if (el) el.classList.toggle('on', keys.has(k));
        }
    }

    // -- Cleanup --------------------------------------------------------------------
    function cleanup() {
        if (removed) return;
        removed = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (document.pointerLockElement) document.exitPointerLock();
        for (let i = 0; i < 17; i++) ctrl({ button: i, pressed: false });
        for (let i = 0; i < 4; i++) ctrl({ axis: i, value: 0 });

        // -- Remove all global listeners to prevent memory leaks on re-inject --
        document.removeEventListener('pointerlockchange', onPointerLockChange);
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mousedown', onMouseDown, true);
        document.removeEventListener('mouseup', onMouseUp, true);
        document.removeEventListener('contextmenu', onContextMenu, true);
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('keyup', onKeyUp, true);
        window.removeEventListener('resize', clampHud);
        window.removeEventListener('message', onWindowMessage);

        if (hudHost.parentNode) hudHost.remove();
        window.__vgpad_mouse_mode = false;
        window.__vgpad_mouse_mode_remove = null;
    }
    window.__vgpad_mouse_mode_remove = cleanup;

    // -- External messages ----------------------------------------------------------
    function onWindowMessage(e) {
        if (!e.data) return;
        const { type } = e.data;
        if (type === 'VGPAD_STATUS' && e.data.data?.event === 'disconnected') cleanup();
        if (type === 'VGPAD_MOUSE_REMOVE') { cleanup(); window.postMessage({ type: 'VGPAD_MOUSE_REMOVED' }, '*'); }

        if (type === 'VGPAD_SET_BINDINGS' && e.data.bindings) {
            bindings = e.data.bindings; rebuildGrid();
        }
        if (type === 'VGPAD_SET_MOUSE_SETTINGS' && e.data.settings) {
            ms = { ...ms, ...e.data.settings }; updateTips();
        }
        // Curve update: expect { points: [{x,y}, ...] }
        if (type === 'VGPAD_SET_CURVE' && Array.isArray(e.data.points)) {
            curvePoints = e.data.points.slice().sort((a, b) => a.x - b.x);
            updateTips();
        }
        if (type === 'VGPAD_SET_HUD_OPACITY' && typeof e.data.opacity === 'number') {
            hudHost.style.opacity = String(Math.max(0.1, Math.min(1, e.data.opacity)));
        }
    }
    window.addEventListener('message', onWindowMessage);

    rafId = requestAnimationFrame(tick);
    updateHUD();
    console.log('[VGPad] 🖱 KB+Mouse v17 mounted');
})();
