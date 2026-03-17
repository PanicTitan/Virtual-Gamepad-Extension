/**
 * overlay.js — Floating In-Page Virtual Controller 
 *
 * Inspired by virtual-gamepad-lib by KW-M:
 *   {@link https://github.com/KW-M/virtual-gamepad-lib}
 *
 * UI event isolation rules (so a gamepad cursor cannot accidentally hit UI chrome):
 *   - LT / RT tracks: stopPropagation inside their handlers (no capture phase needed)
 *   - SEL / STA / Home buttons: capture-phase absorbPointer
 *   - Close / Minimize buttons: capture-phase absorbPointer
 *   - D-pad, face buttons, bumpers, joysticks: no extra isolation needed
 *
 * @module overlay
 */
(function () {
    if (document.getElementById('__vgpad_overlay_root')) return;

    // -- Host ---------------------------------------------------------------------
    const host = document.createElement('div');
    host.id = '__vgpad_overlay_root';
    host.style.cssText = [
        'position:fixed', 'z-index:2147483647',
        'bottom:16px', 'right:16px', 'top:auto', 'left:auto',
        'pointer-events:none', 'transition:none',
    ].join(';');
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });

    // -- Theme definitions ---------------------------------------------------------
    /**
     * Face-button skin per theme.  Only labels and colours change.
     * Layout, indices, and event handlers stay the same.
     * @type {Object<string, Object<number, { l:string, c:string }>>}
     */
    const THEMES = {
        xbox: {
            0: { l: 'A', c: '#22c55e' }, 1: { l: 'B', c: '#ef4444' },
            2: { l: 'X', c: '#3b82f6' }, 3: { l: 'Y', c: '#f59e0b' },
        },
        ps: {
            0: { l: '✕', c: '#5b8ff5' }, 1: { l: '○', c: '#f87171' },
            2: { l: '□', c: '#f0a0d0' }, 3: { l: '△', c: '#4df1a4' },
        },
        switch: {
            // Nintendo swaps A↔B and X↔Y vs Xbox
            0: { l: 'B', c: '#ef4444' }, 1: { l: 'A', c: '#22c55e' },
            2: { l: 'Y', c: '#f59e0b' }, 3: { l: 'X', c: '#3b82f6' },
        },
    };

    let currentTheme = 'xbox';
    let hapticEnabled = true;
    /** @type {number|null} Timer to clear haptic animation */
    let hapticTimer = null;

    // -- Styles --------------------------------------------------------------------
    const style = document.createElement('style');
    style.textContent = `
        @import url('https://fonts.googleapis.com/css2?family=Rajdhani:wght@600;700&display=swap');

        *,
        *::before,
        *::after {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            user-select: none;
            -webkit-user-select: none;
        }

        :host {
            all: initial;
        }

        /* -- Panel shell -- */
        #panel {
            pointer-events: all;
            background: rgba(8, 10, 14, 0.95);
            border: 1px solid rgba(0, 229, 255, 0.25);
            border-radius: 12px;
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            box-shadow: 0 8px 40px rgba(0, 0, 0, 0.9), inset 0 1px 0 rgba(255, 255, 255, 0.05);
            width: 310px;
            font-family: 'Rajdhani', sans-serif;
            overflow: visible;
            position: relative;
            transition: box-shadow 0.2s, border-color 0.2s;
        }

        #panel-inner {
            border-radius: 12px;
            overflow: hidden;
        }

        /* -- Haptic ripple ring: sits outside the panel, animates outward -- */
        #haptic-ring {
            position: absolute;
            inset: -2px;
            border-radius: 14px;
            border: 2px solid transparent;
            pointer-events: none;
            opacity: 0;
            z-index: -1;
        }

        @keyframes ring-strong {
            0% {
                inset: -2px;
                opacity: 0.9;
                border-color: #f59e0b;
                box-shadow: 0 0 18px rgba(245, 158, 11, 0.5);
            }

            100% {
                inset: -14px;
                opacity: 0;
                border-color: #f59e0b;
            }
        }

        @keyframes ring-weak {
            0% {
                inset: -2px;
                opacity: 0.8;
                border-color: #00e5ff;
                box-shadow: 0 0 14px rgba(0, 229, 255, 0.4);
            }

            100% {
                inset: -12px;
                opacity: 0;
                border-color: #00e5ff;
            }
        }

        @keyframes panel-shake {

            0%,
            100% {
                transform: translateX(0) rotate(0deg);
            }

            15% {
                transform: translateX(-3px) rotate(-0.4deg);
            }

            30% {
                transform: translateX(3px) rotate(0.4deg);
            }

            50% {
                transform: translateX(-2px) rotate(-0.2deg);
            }

            70% {
                transform: translateX(2px) rotate(0.2deg);
            }

            85% {
                transform: translateX(-1px);
            }
        }

        #panel.shaking {
            animation: panel-shake 0.25s ease-out;
        }

        /* -- Header -- */
        #header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 10px 5px;
            background: linear-gradient(180deg, rgba(0, 229, 255, 0.08), rgba(0, 229, 255, 0.02));
            border-bottom: 1px solid rgba(0, 229, 255, 0.12);
            cursor: grab;
        }

        #header:active {
            cursor: grabbing;
        }

        #header-title {
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 3px;
            color: #00e5ff;
            text-transform: uppercase;
        }

        .hdr-right {
            display: flex;
            align-items: center;
            gap: 6px;
        }

        /* Motor bars — brightness and colour change with haptic intensity */
        .motor-wrap {
            display: flex;
            align-items: center;
            gap: 3px;
        }

        .motor-lbl {
            font-size: 6px;
            letter-spacing: 1px;
            color: rgba(255, 255, 255, 0.18);
            text-transform: uppercase;
        }

        .motor {
            width: 18px;
            height: 6px;
            border-radius: 3px;
            background: rgba(255, 255, 255, 0.07);
            border: 1px solid rgba(255, 255, 255, 0.08);
            position: relative;
            overflow: hidden;
        }

        .motor-fill {
            position: absolute;
            left: 0;
            top: 0;
            height: 100%;
            width: 0%;
            border-radius: 3px;
            transition: width 0.08s, background 0.1s;
        }

        @keyframes motor-pulse {

            0%,
            100% {
                opacity: 1;
            }

            50% {
                opacity: 0.55;
            }
        }

        .motor.active .motor-fill {
            animation: motor-pulse 0.12s infinite;
        }

        .hdr-btn {
            background: none;
            border: none;
            cursor: pointer;
            padding: 0 4px;
            line-height: 1;
            font-size: 13px;
            color: rgba(255, 255, 255, 0.25);
            transition: color 0.15s;
        }

        .hdr-btn:hover {
            color: #fff;
        }

        #close-btn:hover {
            color: #ff3a6e;
        }

        #body {
            padding: 8px 10px 10px;
            display: flex;
            flex-direction: column;
            gap: 7px;
        }

        #body.collapsed {
            display: none;
        }

        .btn {
            background: rgba(255, 255, 255, 0.04);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 5px;
            color: #bcc8d4;
            font-family: inherit;
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 1.5px;
            text-transform: uppercase;
            cursor: pointer;
            padding: 5px 8px;
            transition: background 0.07s, border-color 0.07s, color 0.07s;
            touch-action: none;
        }

        .btn:active,
        .btn.pressed {
            background: rgba(0, 229, 255, 0.2);
            border-color: #00e5ff;
            color: #00e5ff;
        }

        .row {
            display: flex;
            gap: 5px;
            align-items: center;
        }

        .row.spread {
            justify-content: space-between;
        }

        .bumper {
            flex: 1;
            text-align: center;
        }

        .trig-col {
            flex: 1;
            display: flex;
            flex-direction: column;
            gap: 3px;
        }

        .trig-label {
            font-size: 8px;
            letter-spacing: 1px;
            color: #3a4a5c;
            text-align: center;
            text-transform: uppercase;
        }

        .trig-track {
            height: 12px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 3px;
            position: relative;
            cursor: pointer;
            touch-action: none;
            overflow: hidden;
        }

        .trig-fill {
            position: absolute;
            left: 0;
            top: 0;
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, #7c3aed, #00e5ff);
            border-radius: 2px;
            transition: width 0.04s;
        }

        .dpad {
            display: grid;
            grid-template-columns: repeat(3, 26px);
            grid-template-rows: repeat(3, 26px);
            gap: 2px;
        }

        .dpad-btn {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 3px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            color: #9ab;
            font-size: 9px;
            touch-action: none;
        }

        .dpad-btn:active,
        .dpad-btn.pressed {
            background: rgba(0, 229, 255, 0.2);
            border-color: #00e5ff;
            color: #00e5ff;
        }

        .dpad-center {
            background: rgba(255, 255, 255, 0.02);
            border: 1px solid rgba(255, 255, 255, 0.05);
            border-radius: 3px;
        }

        .center-col {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 4px;
        }

        .sys-btn {
            border-radius: 10px;
            font-size: 8px;
            padding: 3px 7px;
            letter-spacing: 1px;
        }

        .sys-btn:active,
        .sys-btn.pressed {
            background: rgba(124, 58, 237, 0.3);
            border-color: #7c3aed;
            color: #a78bfa;
        }

        .home-btn {
            width: 24px;
            height: 24px;
            border-radius: 50%;
            border: 1px solid #7c3aed;
            color: #7c3aed;
            font-size: 12px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            touch-action: none;
            transition: background 0.07s;
        }

        .home-btn:active,
        .home-btn.pressed {
            background: rgba(124, 58, 237, 0.3);
            color: #a78bfa;
        }

        .face-grid {
            display: grid;
            grid-template-columns: repeat(3, 30px);
            grid-template-rows: repeat(3, 30px);
            gap: 2px;
        }

        .face-btn {
            border: 2px solid;
            background: transparent;
            border-radius: 50%;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: inherit;
            font-size: 11px;
            font-weight: 700;
            touch-action: none;
            transition: background 0.07s;
        }

        /* Default Xbox colours — overridden by applyTheme() */
        .face-btn.a {
            border-color: #22c55e;
            color: #22c55e;
        }

        .face-btn.a:active,
        .face-btn.a.pressed {
            background: #22c55e;
            color: #000;
        }

        .face-btn.b {
            border-color: #ef4444;
            color: #ef4444;
        }

        .face-btn.b:active,
        .face-btn.b.pressed {
            background: #ef4444;
            color: #000;
        }

        .face-btn.x {
            border-color: #3b82f6;
            color: #3b82f6;
        }

        .face-btn.x:active,
        .face-btn.x.pressed {
            background: #3b82f6;
            color: #000;
        }

        .face-btn.y {
            border-color: #f59e0b;
            color: #f59e0b;
        }

        .face-btn.y:active,
        .face-btn.y.pressed {
            background: #f59e0b;
            color: #000;
        }

        .sticks-row {
            display: flex;
            justify-content: space-between;
            gap: 6px;
        }

        .stick-wrap {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 3px;
        }

        .stick-label {
            font-size: 7px;
            letter-spacing: 2px;
            color: #3a4a5c;
            text-transform: uppercase;
        }

        .stick-zone {
            width: 70px;
            height: 70px;
            background: rgba(255, 255, 255, 0.03);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 50%;
            position: relative;
            cursor: crosshair;
            touch-action: none;
        }

        .stick-zone::before {
            content: '';
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 1px;
            height: 80%;
            background: rgba(255, 255, 255, 0.06);
        }

        .stick-zone::after {
            content: '';
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 80%;
            height: 1px;
            background: rgba(255, 255, 255, 0.06);
        }

        .stick-knob {
            width: 22px;
            height: 22px;
            background: rgba(8, 10, 14, 0.9);
            border: 2px solid #00e5ff;
            border-radius: 50%;
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 2;
            box-shadow: 0 0 8px rgba(0, 229, 255, 0.35);
            cursor: grab;
            touch-action: none;
            transition: box-shadow 0.15s, background 0.15s;
        }

        .stick-knob.pressed {
            background: rgba(0, 229, 255, 0.15);
            box-shadow: 0 0 14px rgba(0, 229, 255, 0.6);
        }

        .stick-val {
            font-size: 7px;
            color: #3a4a5c;
            font-family: monospace;
            letter-spacing: 0.5px;
        }

        .divider {
            height: 1px;
            background: rgba(255, 255, 255, 0.05);
        }
    `;
    shadow.appendChild(style);

    // -- HTML ----------------------------------------------------------------------
    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.innerHTML = `
        <div id="haptic-ring"></div>
        <div id="panel-inner">
            <div id="header">
                <span id="header-title">⬡ VGamepad</span>
                <div class="hdr-right">
                    <div class="motor-wrap">
                        <span class="motor-lbl">L</span>
                        <div class="motor" id="motor-l">
                            <div class="motor-fill" id="motor-lf"></div>
                        </div>
                        <div class="motor" id="motor-r">
                            <div class="motor-fill" id="motor-rf"></div>
                        </div>
                        <span class="motor-lbl">R</span>
                    </div>
                    <button class="hdr-btn" id="min-btn" title="Minimize">—</button>
                    <button class="hdr-btn" id="close-btn" title="Remove gamepad">✕</button>
                </div>
            </div>
            <div id="body">
                <div class="row spread">
                    <button class="btn bumper" data-btn="4">LB</button>
                    <button class="btn bumper" data-btn="5">RB</button>
                </div>
                <div class="row spread">
                    <div class="trig-col">
                        <div class="trig-label">LT</div>
                        <div class="trig-track" id="lt">
                            <div class="trig-fill" id="lt-fill"></div>
                        </div>
                    </div>
                    <div class="trig-col">
                        <div class="trig-label">RT</div>
                        <div class="trig-track" id="rt">
                            <div class="trig-fill" id="rt-fill"></div>
                        </div>
                    </div>
                </div>
                <div class="divider"></div>
                <div class="row spread" style="align-items:center;">
                    <div class="dpad">
                        <div></div>
                        <div class="dpad-btn" data-btn="12">▲</div>
                        <div></div>
                        <div class="dpad-btn" data-btn="14">◀</div>
                        <div class="dpad-center"></div>
                        <div class="dpad-btn" data-btn="15">▶</div>
                        <div></div>
                        <div class="dpad-btn" data-btn="13">▼</div>
                        <div></div>
                    </div>
                    <div class="center-col">
                        <button class="btn sys-btn" data-btn="8">SEL</button>
                        <button class="home-btn" data-btn="16">⊙</button>
                        <button class="btn sys-btn" data-btn="9">STA</button>
                    </div>
                    <div class="face-grid">
                        <div></div>
                        <div class="face-btn y" data-btn="3">Y</div>
                        <div></div>
                        <div class="face-btn x" data-btn="2">X</div>
                        <div></div>
                        <div class="face-btn b" data-btn="1">B</div>
                        <div></div>
                        <div class="face-btn a" data-btn="0">A</div>
                        <div></div>
                    </div>
                </div>
                <div class="divider"></div>
                <div class="sticks-row">
                    <div class="stick-wrap">
                        <div class="stick-label">L3 · click</div>
                        <div class="stick-zone" id="sz-l">
                            <div class="stick-knob" id="sk-l" data-btn="10"></div>
                        </div>
                        <div class="stick-val" id="lv">0.00 · 0.00</div>
                    </div>
                    <div class="stick-wrap">
                        <div class="stick-label">R3 · click</div>
                        <div class="stick-zone" id="sz-r">
                            <div class="stick-knob" id="sk-r" data-btn="11"></div>
                        </div>
                        <div class="stick-val" id="rv">0.00 · 0.00</div>
                    </div>
                </div>
            </div>
        </div>
    `;
    shadow.appendChild(panel);

    // -- Helpers -------------------------------------------------------------------
    /** @param {object} payload */
    function ctrl(payload) { window.postMessage({ type: 'VGPAD_CONTROL', payload }, '*'); }

    /** Remove the overlay and signal content.js. */
    function remove() {
        window.removeEventListener('resize', clampToViewport);
        window.removeEventListener('message', onOverlayMessage); // <-- Remove zombie listener
        host.remove();
        window.postMessage({ type: 'VGPAD_OVERLAY_REMOVED' }, '*');
        window.__vgpad_overlay_remove = null;
    }

    // -- Theme ---------------------------------------------------------------------
    /**
     * Apply a named button theme to the face buttons.
     * Updates text content, border colour, and text colour.
     * Pressed-state colours are injected via a dynamic <style> element.
     * @param {string} name - 'xbox' | 'ps' | 'switch'
     */
    function applyTheme(name) {
        const theme = THEMES[name] || THEMES.xbox;
        currentTheme = name;
        let dynCss = '';
        Object.entries(theme).forEach(([idx, { l, c }]) => {
            const el = shadow.querySelector(`.face-btn[data-btn="${idx}"]`);
            if (el) { el.textContent = l; el.style.borderColor = c; el.style.color = c; }
            dynCss += `.face-btn[data-btn="${idx}"]:active,.face-btn[data-btn="${idx}"].pressed{background:${c};color:#000;}`;
        });
        let dynStyle = shadow.getElementById('__theme_style');
        if (!dynStyle) {
            dynStyle = document.createElement('style');
            dynStyle.id = '__theme_style';
            shadow.appendChild(dynStyle);
        }
        dynStyle.textContent = dynCss;
    }

    // -- Haptic feedback -----------------------------------------------------------
    /**
     * Animate the motor bars, shake the panel, and fire a ripple ring.
     * Intensity values come directly from the game's vibrationActuator call.
     *
     * Visual language:
     *   - Left motor  (strong, low-freq rumble): orange  bar
     *   - Right motor (weak,  high-freq buzz  ): cyan    bar
     *   - Ring colour transitions with strong magnitude
     *   - Panel shake amplitude ~ strong magnitude
     *
     * @param {{ strongMagnitude?:number, weakMagnitude?:number, duration?:number }} params
     */
    function showHapticPulse(params = {}) {
        if (!hapticEnabled) return;

        const strong = Math.max(0, Math.min(1, params.strongMagnitude || 0));
        const weak = Math.max(0, Math.min(1, params.weakMagnitude || 0));
        const duration = Math.min(600, params.duration || 200);

        // Motor bars: fill width and colour by magnitude
        const motorL = shadow.getElementById('motor-l');
        const motorLF = shadow.getElementById('motor-lf');
        const motorR = shadow.getElementById('motor-r');
        const motorRF = shadow.getElementById('motor-rf');

        if (motorL && motorLF) {
            motorL.classList.add('active');
            motorLF.style.width = (strong * 100) + '%';
            motorLF.style.background = strong > 0.5
                ? `linear-gradient(90deg,#f59e0b,#ef4444)`
                : `linear-gradient(90deg,#7c3aed,#f59e0b)`;
        }
        if (motorR && motorRF) {
            motorR.classList.add('active');
            motorRF.style.width = (weak * 100) + '%';
            motorRF.style.background = `linear-gradient(90deg,#00e5ff,#3b82f6)`;
        }

        // Panel border glow
        panel.style.borderColor = strong > 0.3 ? `rgba(245,158,11,${0.4 + strong * 0.5})` : `rgba(0,229,255,${0.3 + weak * 0.4})`;

        // Ripple ring
        const ring = shadow.getElementById('haptic-ring');
        if (ring) {
            ring.style.animation = 'none';
            ring.offsetHeight;   // force reflow to restart animation
            ring.style.animation = strong > 0.25 ? `ring-strong ${duration * 0.8}ms ease-out forwards` : `ring-weak ${duration * 0.8}ms ease-out forwards`;
        }

        // Panel shake (only when strong motor fires significantly)
        if (strong > 0.1) {
            panel.classList.remove('shaking');
            panel.offsetHeight;
            panel.classList.add('shaking');
        }

        if (hapticTimer) clearTimeout(hapticTimer);
        hapticTimer = setTimeout(() => {
            if (motorL) motorL.classList.remove('active');
            if (motorR) motorR.classList.remove('active');
            if (motorLF) { motorLF.style.width = '0%'; }
            if (motorRF) { motorRF.style.width = '0%'; }
            panel.style.borderColor = '';
            panel.classList.remove('shaking');
        }, duration);
    }

    // -- Minimize / Close ----------------------------------------------------------
    let minimized = false;
    shadow.getElementById('min-btn').addEventListener('click', () => {
        minimized = !minimized;
        shadow.getElementById('body').classList.toggle('collapsed', minimized);
        shadow.getElementById('min-btn').textContent = minimized ? '□' : '—';
        clampToViewport();
    });
    shadow.getElementById('close-btn').addEventListener('click', () => {
        window.postMessage({ type: 'VGPAD_REMOVE' }, '*');
        remove();
    });

    // -- Viewport clamping ---------------------------------------------------------
    function clampToViewport() {
        if (host.style.bottom !== 'auto' || host.style.right !== 'auto') {
            const r = host.getBoundingClientRect();
            host.style.left = r.left + 'px'; host.style.top = r.top + 'px';
            host.style.right = 'auto'; host.style.bottom = 'auto';
        }
        const W = panel.offsetWidth || 310, H = panel.offsetHeight || 300;
        const r = host.getBoundingClientRect();
        host.style.left = Math.max(0, Math.min(window.innerWidth - W, r.left)) + 'px';
        host.style.top = Math.max(0, Math.min(window.innerHeight - H, r.top)) + 'px';
    }
    window.addEventListener('resize', clampToViewport);

    // -- Drag ----------------------------------------------------------------------
    let dragActive = false, dragOffX = 0, dragOffY = 0;
    const header = shadow.getElementById('header');
    header.addEventListener('pointerdown', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        dragActive = true;
        const r = host.getBoundingClientRect();
        dragOffX = e.clientX - r.left; dragOffY = e.clientY - r.top;
        header.setPointerCapture(e.pointerId); e.preventDefault();
    });
    header.addEventListener('pointermove', (e) => {
        if (!dragActive) return;
        const W = panel.offsetWidth || 310, H = panel.offsetHeight || 300;
        host.style.left = Math.max(0, Math.min(window.innerWidth - W, e.clientX - dragOffX)) + 'px';
        host.style.top = Math.max(0, Math.min(window.innerHeight - H, e.clientY - dragOffY)) + 'px';
        host.style.right = 'auto'; host.style.bottom = 'auto';
    });
    header.addEventListener('pointerup', () => { dragActive = false; });
    header.addEventListener('pointercancel', () => { dragActive = false; });

    // -- Pointer isolation for UI-only chrome --------------------------------------
    /**
     * Absorb pointer events so they cannot propagate to the game page.
     * Used only on buttons that sit in areas where a gamepad cursor might stray
     * (SEL/STA/Home in the centre strip, and the header close/min buttons).
     * @param {PointerEvent} e
     */
    function absorbPointer(e) {
        e.stopPropagation();
        e.stopImmediatePropagation();
    }

    // Header chrome — capture phase so even pointer-captured events are swallowed
    ['close-btn', 'min-btn'].forEach(id => {
        const el = shadow.getElementById(id); if (!el) return;
        ['pointerdown', 'pointerup', 'pointermove', 'pointercancel']
            .forEach(ev => el.addEventListener(ev, absorbPointer, true));
    });

    // -- Generic button binding ----------------------------------------------------
    /**
     * SEL (8), STA (9), Home (16) sit in the centre strip and can be hit by a
     * gamepad-driven cursor moving through the panel.  They absorb pointer events
     * in the capture phase.  All other buttons (face, bumpers, d-pad) are left
     * alone — they're at the edges and rarely targeted by cursor drift.
     */
    const UI_ONLY_BTN = new Set([8, 9, 16]);

    shadow.querySelectorAll('[data-btn]').forEach(el => {
        const idx = parseInt(el.dataset.btn);
        if (isNaN(idx) || el.classList.contains('stick-knob')) return;
        const uiOnly = UI_ONLY_BTN.has(idx);

        el.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            if (uiOnly) absorbPointer(e);
            el.setPointerCapture(e.pointerId);
            ctrl({ button: idx, pressed: true }); el.classList.add('pressed');
        });
        el.addEventListener('pointerup', (e) => { if (uiOnly) absorbPointer(e); ctrl({ button: idx, pressed: false }); el.classList.remove('pressed'); });
        el.addEventListener('pointercancel', (e) => { if (uiOnly) absorbPointer(e); ctrl({ button: idx, pressed: false }); el.classList.remove('pressed'); });
    });

    // -- Trigger setup -------------------------------------------------------------
    /**
     * Horizontal drag on the trigger track controls the analog value.
     * stopPropagation() is called in every handler so pointer events don't reach
     * the game page — but we do NOT use capture phase here, which would break
     * the drag logic itself.
     *
     * @param {HTMLElement} trackEl
     * @param {HTMLElement} fillEl
     * @param {number}      triggerIdx - 6 = LT, 7 = RT
     */
    function setupTrigger(trackEl, fillEl, triggerIdx) {
        let down = false;
        const valueAt = cx => { const r = trackEl.getBoundingClientRect(); return Math.max(0, Math.min(1, (cx - r.left) / r.width)); };
        const apply = cx => { const v = valueAt(cx); fillEl.style.width = (v * 100) + '%'; ctrl({ trigger: triggerIdx, value: v }); };
        const release = () => { if (!down) return; down = false; fillEl.style.width = '0%'; ctrl({ trigger: triggerIdx, value: 0 }); };

        trackEl.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            e.stopPropagation();   // ← prevent game from seeing this click
            down = true; trackEl.setPointerCapture(e.pointerId); apply(e.clientX);
        });
        trackEl.addEventListener('pointermove', (e) => { e.stopPropagation(); if (down) apply(e.clientX); });
        trackEl.addEventListener('pointerup', (e) => { e.stopPropagation(); release(); });
        trackEl.addEventListener('pointercancel', (e) => { e.stopPropagation(); release(); });
    }

    setupTrigger(shadow.getElementById('lt'), shadow.getElementById('lt-fill'), 6);
    setupTrigger(shadow.getElementById('rt'), shadow.getElementById('rt-fill'), 7);

    // -- Joystick setup ------------------------------------------------------------
    /**
     * @param {HTMLElement} zoneEl
     * @param {HTMLElement} knobEl
     * @param {number} axisX
     * @param {number} axisY
     * @param {HTMLElement} valEl
     * @param {number} btnIdx - L3 (10) or R3 (11)
     */
    function setupStick(zoneEl, knobEl, axisX, axisY, valEl, btnIdx) {
        let active = false, cx, cy, radius, downX, downY, downTime, moved = false;
        const getCenter = () => {
            const r = zoneEl.getBoundingClientRect();
            cx = r.left + r.width / 2; cy = r.top + r.height / 2; radius = r.width / 2 - 11;
        };
        const move = (px, py) => {
            let dx = px - cx, dy = py - cy; const d = Math.hypot(dx, dy);
            if (d > radius) { dx *= radius / d; dy *= radius / d; }
            const nx = dx / radius, ny = dy / radius;
            knobEl.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px))`;
            ctrl({ axis: axisX, value: nx }); ctrl({ axis: axisY, value: ny });
            valEl.textContent = `${nx.toFixed(2)} · ${ny.toFixed(2)}`;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) moved = true;
        };
        const release = (px, py) => {
            if (!active) return; active = false;
            if (!moved && Date.now() - downTime < 300 && Math.hypot(px - downX, py - downY) < 8) {
                ctrl({ button: btnIdx, pressed: true }); knobEl.classList.add('pressed');
                setTimeout(() => { ctrl({ button: btnIdx, pressed: false }); knobEl.classList.remove('pressed'); }, 80);
            }
            knobEl.style.transform = 'translate(-50%,-50%)';
            ctrl({ axis: axisX, value: 0 }); ctrl({ axis: axisY, value: 0 });
            valEl.textContent = '0.00 · 0.00';
        };
        zoneEl.addEventListener('pointerdown', (e) => { e.preventDefault(); active = true; moved = false; downX = e.clientX; downY = e.clientY; downTime = Date.now(); zoneEl.setPointerCapture(e.pointerId); getCenter(); move(e.clientX, e.clientY); });
        zoneEl.addEventListener('pointermove', (e) => { if (active) move(e.clientX, e.clientY); });
        zoneEl.addEventListener('pointerup', (e) => release(e.clientX, e.clientY));
        zoneEl.addEventListener('pointercancel', (e) => release(e.clientX, e.clientY));
    }

    setupStick(shadow.getElementById('sz-l'), shadow.getElementById('sk-l'), 0, 1, shadow.getElementById('lv'), 10);
    setupStick(shadow.getElementById('sz-r'), shadow.getElementById('sk-r'), 2, 3, shadow.getElementById('rv'), 11);

    // -- External messages ---------------------------------------------------------
    function onOverlayMessage(e) {
        if (!e.data) return;
        const { type } = e.data;
        if (type === 'VGPAD_STATUS' && e.data.data?.event === 'disconnected') remove();
        if (type === 'VGPAD_OVERLAY_REMOVE') remove();
        if (type === 'VGPAD_SET_OVERLAY_OPACITY' && typeof e.data.opacity === 'number')
            host.style.opacity = String(Math.max(0.1, Math.min(1, e.data.opacity)));
        if (type === 'VGPAD_SET_THEME' && e.data.theme) applyTheme(e.data.theme);
        if (type === 'VGPAD_SET_HAPTIC_ENABLED') hapticEnabled = !!e.data.enabled;
        if (type === 'VGPAD_HAPTIC' && hapticEnabled) showHapticPulse(e.data.params || {});
    }

    window.addEventListener('message', onOverlayMessage);

    window.__vgpad_overlay_remove = remove;
    applyTheme('xbox');
    console.log('[VGPad] 🎮 Overlay v17 mounted');
})();
