/**
 * sidepanel.js — Side Panel Logic 
 *
 * Inspired by virtual-gamepad-lib by KW-M:
 *   {@link https://github.com/KW-M/virtual-gamepad-lib}
 *   {@link https://kw-m.github.io/virtual-gamepad-lib/}
 *
 * Sync model (robust across SW restarts, panel re-opens, page reloads):
 *   - All user preferences (mode, slot, theme, hotkey, bindings, etc.) are
 *     persisted to chrome.storage.local and loaded fresh every time the panel
 *     opens. They do NOT depend on background.js memory.
 *   - Injection state (injected / everConnected) is tracked in background.js
 *     tabState (ephemeral, per page load) and queried via GET_STATE.
 *   - Mode is also sent to background on every change (SET_PREFERRED_MODE) so
 *     the hotkey always uses the right mode even after a SW restart.
 *
 * Section visibility per mode:
 *   Visual overlay : slot · opacity · haptic · theme · hotkey
 *   Sidebar        : slot · sidebar-controller · hotkey
 *   KB+Mouse       : slot · curve · joystick · bindings · opacity · reference
 *                    profiles · macros · hotkey
 *
 * @module sidepanel
 */

// -- Runtime state --------------------------------------------------------------
let selMode = 'overlay'; // active mode card selection
let actMode = null;      // mode confirmed active in the page
let injected = false;     // page currently has the virtual gamepad
let everConnected = false;     // patch confirmed since last page load
let capId = null;      // binding-row id currently capturing a key
let hkCap = false;     // main toggle-hotkey capture in progress

// -- Defaults ------------------------------------------------------------------
const DEFAULT_HOTKEY = { key: 'g', ctrl: false, alt: true, shift: true, meta: false };
const DEFAULT_MS = { speedMax: 10, moveLerp: 0.75, momentumDecay: 0.85, deadZone: 0.03, circularClamp: true };
const DEFAULT_OP = { overlay: 0.95, hud: 0.92 };
const DEFAULT_SLOT = 0;
const DEFAULT_THEME = 'xbox';
const DEFAULT_BINDINGS = {
    keyboard: { ' ': 0, 'q': 1, 'r': 2, 'f': 3, 'control': 4, 'g': 5, 'tab': 8, 'm': 9, 'shift': 10, 'z': 12, 'x': 13, 'c': 14, 'v': 15, 'b': 16 },
    mouse: { 2: 'lt', 0: 'rt', 1: 11 },
};

/** Built-in sensitivity curve presets. */
const CURVE_PRESETS = {
    linear: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    expo: [{ x: 0, y: 0 }, { x: 0.5, y: 0.25 }, { x: 1, y: 1 }],
    scurve: [{ x: 0, y: 0 }, { x: 0.25, y: 0.05 }, { x: 0.75, y: 0.95 }, { x: 1, y: 1 }],
};

// -- User preferences (loaded from storage on init) -----------------------------
let hotkey = { ...DEFAULT_HOTKEY };
let ms = { ...DEFAULT_MS };
let opacity = { ...DEFAULT_OP };
let bindings = JSON.parse(JSON.stringify(DEFAULT_BINDINGS));
let slot = DEFAULT_SLOT;
let theme = DEFAULT_THEME;
let hapticOn = true;
let curvePreset = 'linear';

/** @type {Array<{x:number,y:number}>} */
let curvePoints = CURVE_PRESETS.linear.map(p => ({ ...p }));

/**
 * @typedef {{ name:string, bindings:object, ms:object, curvePoints:Array, curvePreset:string }} Profile
 * @type {Profile[]}
 */
let profiles = [];
let activeProfile = 0;

/** @type {{ key:string, ctrl:boolean, alt:boolean, shift:boolean, meta:boolean }|null} */
let presetHotkey = null;

/**
 * @typedef {{ action:object, duration:number, delay:number, parallel?:boolean }} MacroStep
 * @typedef {{ name:string, steps:MacroStep[], hotkey:object|null }} MacroDef
 * @type {MacroDef[]}
 */
let macros = [];
let selMacro = 0;  // selected macro index
let selStep = -1; // selected step index in list
let editingStep = -1; // step currently open in editor (-1 = adding new)
let macroPlaying = false;

// -- Input descriptors ---------------------------------------------------------
const INPUTS = [
    { id: 'a', label: 'A  — Jump', idx: 0 },
    { id: 'b', label: 'B  — Build Toggle', idx: 1 },
    { id: 'x', label: 'X  — Reload', idx: 2 },
    { id: 'y', label: 'Y  — Pickaxe', idx: 3 },
    { id: 'lb', label: 'LB — Crouch', idx: 4 },
    { id: 'rb', label: 'RB — Edit', idx: 5 },
    { id: 'lt', label: 'LT — ADS', idx: 'lt' },
    { id: 'rt', label: 'RT — Fire', idx: 'rt' },
    { id: 'sel', label: 'Select', idx: 8 },
    { id: 'sta', label: 'Start', idx: 9 },
    { id: 'l3', label: 'L3 — Sprint', idx: 10 },
    { id: 'r3', label: 'R3 — Melee', idx: 11 },
    { id: 'du', label: 'D↑ — Wall', idx: 12 },
    { id: 'dd', label: 'D↓ — Floor', idx: 13 },
    { id: 'dl', label: 'D← — Stairs', idx: 14 },
    { id: 'dr', label: 'D→ — Roof', idx: 15 },
    { id: 'home', label: 'Home — Emote', idx: 16 },
];

/**
 * Mouse→joystick slider definitions.
 * speedMax is the DIVISOR: rawDelta / speedMax = RS value.
 * Lower divisor → stick reaches ±1 with fewer pixels → more sensitive.
 */
const MS_DEFS = [
    { key: 'speedMax', label: 'Sensitivity', desc: 'Pixels/frame needed for full stick deflection.', lo: '2 — very fast', hi: '40 — very slow', min: 2, max: 40, step: 1, dec: 0 },
    { key: 'moveLerp', label: 'Response', desc: 'How quickly RS snaps to mouse speed.', lo: '0.05 — gradual', hi: '1.0 — instant', min: 0.05, max: 1.0, step: 0.01, dec: 2 },
    { key: 'momentumDecay', label: 'Momentum', desc: 'Glide-back speed after mouse stops.', lo: '0.5 — long glide', hi: '0.99 — snappy', min: 0.50, max: 0.99, step: 0.01, dec: 2 },
    { key: 'deadZone', label: 'Dead Zone', desc: 'Values below this snap to zero.', lo: '0 — none', hi: '0.2 — wide', min: 0.00, max: 0.20, step: 0.01, dec: 2 },
];

// -- DOM refs ------------------------------------------------------------------
const dot = document.getElementById('dot');
const stxt = document.getElementById('stxt');
const btnInj = document.getElementById('btn-inj');
const btnRem = document.getElementById('btn-rem');
const warnEl = document.getElementById('warn');
const scEl = document.getElementById('sc');
const msSec = document.getElementById('ms-sec');
const kbSec = document.getElementById('kb-sec');
const kmSec = document.getElementById('km-sec');
const blEl = document.getElementById('bl');
const kmEl = document.getElementById('km');
const msRows = document.getElementById('ms-rows');
const opOverlayRow = document.getElementById('op-overlay-row');
const opHudRow = document.getElementById('op-hud-row');

// -- Messaging -----------------------------------------------------------------
/** Send a message to background (which relays to content / page). */
function tx(msg) { chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError); }

// -- Status helpers ------------------------------------------------------------
function setStatus(cls, msg) {
    dot.className = 'dot' + (cls ? ' ' + cls : '');
    stxt.className = cls || '';
    stxt.textContent = msg;
}
function syncWarn() {
    warnEl.classList.toggle('show', !injected && !everConnected);
}

// -- Section visibility --------------------------------------------------------
/**
 * Show/hide sidebar sections based on the currently selected mode.
 *
 * Visual overlay: slot · overlay-opacity · haptic · theme · hotkey
 * Sidebar:        slot · sidebar-controller · hotkey
 * KB+Mouse:       slot · curve · joystick · bindings · hud-opacity · reference
 *                 profiles · macros · hotkey
 */
function syncSections() {
    const isOverlay = selMode === 'overlay';
    const isSidebar = selMode === 'sidebar';
    const isMouse = selMode === 'mouse';

    // Sidebar controller (sidebar mode only, and only when injected)
    scEl.classList.toggle('show', isSidebar && injected);

    // Sections exclusive to Visual overlay
    document.getElementById('haptic-sec').style.display = isOverlay ? '' : 'none';
    document.getElementById('theme-sec').style.display = isOverlay ? '' : 'none';
    // Overlay opacity: between slot and haptic (overlay only)
    document.getElementById('op-overlay-sec').style.display = isOverlay ? '' : 'none';
    // HUD opacity: between bindings and key reference (mouse only)
    document.getElementById('op-hud-sec').classList.toggle('show', isMouse);

    // KB+Mouse-only sections
    document.getElementById('curve-sec').classList.toggle('show', isMouse);
    msSec.classList.toggle('show', isMouse);
    kbSec.classList.toggle('show', isMouse);
    kmSec.classList.toggle('show', isMouse);
    document.getElementById('preset-sec').classList.toggle('show', isMouse);
    document.getElementById('macro-sec').classList.toggle('show', isMouse);

    if (isMouse) { buildKm(); drawCurve(); }
}

// -- Mode selection ------------------------------------------------------------
/**
 * Switch the active mode card and optionally hot-switch the in-page layer.
 * Always persists the selection to chrome.storage.local AND to background.
 *
 * @param {string}  m         - 'overlay' | 'sidebar' | 'mouse'
 * @param {boolean} hotSwitch - true = also send SET_MODE to page if injected
 */
function selectMode(m, hotSwitch = true) {
    selMode = m;
    ['overlay', 'sidebar', 'mouse'].forEach(x =>
        document.getElementById(`mode-${x}`).classList.toggle('active', x === m)
    );
    syncSections();

    // Persist so re-opening the panel restores the right mode
    chrome.storage.local.set({ preferredMode: m });
    tx({ from: 'sidepanel', action: 'SET_PREFERRED_MODE', mode: m });

    if (hotSwitch && injected && actMode !== m) {
        tx({ from: 'sidepanel', action: 'SET_MODE', mode: m });
        actMode = m;
        if (m === 'mouse') setTimeout(pushMouseConfig, 300);
        if (m !== 'mouse') setTimeout(() => tx({ from: 'sidepanel', action: 'SET_OVERLAY_OPACITY', opacity: opacity.overlay }), 300);
        if (m === 'overlay') setTimeout(() => {
            tx({ from: 'sidepanel', action: 'SET_THEME', theme });
            tx({ from: 'sidepanel', action: 'SET_HAPTIC_ENABLED', enabled: hapticOn });
        }, 350);
    }
}

document.getElementById('mode-overlay').addEventListener('click', () => selectMode('overlay'));
document.getElementById('mode-sidebar').addEventListener('click', () => selectMode('sidebar'));
document.getElementById('mode-mouse').addEventListener('click', () => selectMode('mouse'));

/** Push all KB+Mouse-specific settings to the active page script. */
function pushMouseConfig() {
    tx({ from: 'sidepanel', action: 'SET_BINDINGS', bindings });
    tx({ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: ms });
    tx({ from: 'sidepanel', action: 'SET_HOTKEY', hotkey });
    tx({ from: 'sidepanel', action: 'SET_HUD_OPACITY', opacity: opacity.hud });
    tx({ from: 'sidepanel', action: 'SET_CURVE', points: curvePoints });
    pushMacroHotkeys();
}

/**
 * Send all macro hotkey definitions to the content script so it can fire
 * PLAY_MACRO while the game page is focused (sidepanel isn't focused then).
 * Called whenever macros change or after inject.
 */
function pushMacroHotkeys() {
    // Only send macros that actually have a hotkey set
    const defs = macros
        .filter(m => m.hotkey?.key)
        .map(m => ({ hotkey: m.hotkey, macro: m }));
    tx({ from: 'sidepanel', action: 'SET_MACRO_HOTKEYS', defs });

    // Always push preset cycle data alongside macro hotkeys — both are needed
    // for in-page hotkey listeners in content.js.
    pushPresetCycle();
}

/**
 * Push the preset cycle hotkey + current profiles to the content script so
 * profile cycling works while the game page is focused (not the sidebar).
 * Called whenever profiles or the preset hotkey change.
 */
function pushPresetCycle() {
    tx({
        from: 'sidepanel',
        action: 'SET_PRESET_CYCLE',
        hotkey: presetHotkey,
        profiles,
        activeProfile,
    });
}

/** Push all post-inject settings for the current mode. */
function pushAllConfig() {
    tx({ from: 'sidepanel', action: 'SET_SLOT', slot });
    if (selMode === 'mouse') {
        pushMouseConfig();
    } else {
        tx({ from: 'sidepanel', action: 'SET_OVERLAY_OPACITY', opacity: opacity.overlay });
        if (selMode === 'overlay') {
            tx({ from: 'sidepanel', action: 'SET_THEME', theme });
            tx({ from: 'sidepanel', action: 'SET_HAPTIC_ENABLED', enabled: hapticOn });
        }
    }
}

// -- Inject / Remove -----------------------------------------------------------
btnInj.addEventListener('click', () => {
    setStatus('warn', 'ACTIVATING…');
    tx({ from: 'sidepanel', action: 'INJECT', mode: selMode });
    injected = true; actMode = selMode;
    updateUI(true);
    setTimeout(pushAllConfig, 300);
});

btnRem.addEventListener('click', () => {
    tx({ from: 'sidepanel', action: 'REMOVE' });
    disconnect();
});

/**
 * Sync all UI chrome to the injection state.
 * @param {boolean} on
 */
function updateUI(on) {
    injected = on;
    btnInj.classList.toggle('hidden', on);
    btnRem.classList.toggle('show', on);
    syncSections();
    syncWarn();
}

function disconnect() {
    injected = false; actMode = null;
    updateUI(false);
    setStatus('', 'DISCONNECTED — SELECT MODE & INJECT');
}

// -- Background messages --------------------------------------------------------
chrome.runtime.onMessage.addListener((msg) => {

    if (msg.action === 'STATUS') {
        const ev = msg.data?.event;
        if (ev === 'connected') {
            // Fresh inject confirmed by the page's injected.js
            actMode = selMode; injected = true; everConnected = true;
            updateUI(true);
            setStatus('ok', `ACTIVE · ${selMode.toUpperCase()} ✓`);
            setTimeout(pushAllConfig, 200);
        } else if (ev === 'already_active') {
            // Panel re-opened while page already has a virtual gamepad running.
            // Re-push all settings so the page script reflects current panel state.
            actMode = selMode; injected = true; everConnected = true;
            updateUI(true);
            setStatus('ok', `ACTIVE · ${actMode.toUpperCase()} ✓`);
            setTimeout(pushAllConfig, 200);
        } else if (ev === 'disconnected') {
            disconnect();
        }
    }

    if (msg.action === 'HOTKEY_INJECT') {
        // Global hotkey toggled the gamepad on while the panel may not have been open.
        // Use the mode that was actually injected (from background) rather than the
        // panel's current selMode, in case they diverged after a SW restart.
        const injectedMode = msg.data?.mode || selMode;
        if (injectedMode !== selMode) selectMode(injectedMode, false);
        injected = true; actMode = injectedMode; everConnected = true;
        updateUI(true);
        setStatus('ok', `ACTIVE · ${injectedMode.toUpperCase()} ✓`);
        setTimeout(pushAllConfig, 300);
        // Re-query to confirm real state (handles any residual desync)
        setTimeout(queryState, 500);
    }

    if (msg.action === 'HOTKEY_REMOVE') {
        disconnect();
        // Re-query after a tick to ensure background's tabState is settled
        setTimeout(queryState, 200);
    }

    // Content script cycled profile via in-page hotkey — update panel UI to match.
    if (msg.action === 'PROFILE_CYCLED') {
        const idx = msg.data?.activeProfile;
        if (typeof idx === 'number' && profiles[idx]) {
            activeProfile = idx;
            // Apply profile settings to panel state (updates sliders/bindings UI)
            // then re-render the profile list so the active highlight moves.
            applyProfileSettings(profiles[activeProfile]);
            renderPresetList();
        }
    }

    if (msg.action === 'TAB_CHANGED' || msg.action === 'TAB_NAVIGATED') {
        everConnected = false;
        if (injected) {
            disconnect();
            setStatus('warn', msg.action === 'TAB_NAVIGATED'
                ? 'PAGE RELOADED — REFRESH &amp; RE-INJECT'
                : 'TAB CHANGED — RE-INJECT ON NEW PAGE');
        }
        syncWarn();
        if (msg.action === 'TAB_CHANGED') setTimeout(queryState, 150);
    }
});

// -- Query injection state from background --------------------------------------
/**
 * Ask background for the real injection state of the active tab.
 * Only updates injection status — mode is managed from storage.
 */
/**
 * Ask background for the real injection state of the active tab.
 *
 * When we detect the gamepad is active but the panel was showing disconnected:
 *  1. pushAllConfig() is called immediately — direct, reliable, no extra hops.
 *  2. PING_ACTIVATE is also sent as belt-and-suspenders to trigger the
 *     injected.js 'already_active' event (needed for gamepad connect events).
 */
function queryState() {
    chrome.runtime.sendMessage({ from: 'sidepanel', action: 'GET_STATE' }, (res) => {
        if (chrome.runtime.lastError || !res) return;
        const { state } = res;
        if (!state) return;

        everConnected = !!state.everConnected;

        // Sync mode from the content-pinged live state (authoritative after SW restart)
        if (state.mode && state.mode !== selMode) {
            selectMode(state.mode, false);
        }

        const nowInjected = !!state.injected;
        const wasInjected = injected;

        if (nowInjected !== injected) {
            injected = nowInjected;
            updateUI(injected);
        }

        if (injected) {
            actMode = actMode || selMode;
            setStatus('ok', `ACTIVE · ${actMode.toUpperCase()} ✓`);

            if (!wasInjected) {
                // Panel was showing disconnected but the gamepad is actually live.
                //
                // Push all settings immediately (100ms) — this is direct and reliable,
                // not dependent on the multi-hop PING_ACTIVATE chain.
                //
                // Also send PING_ACTIVATE (300ms) as belt-and-suspenders: injected.js
                // fires 'already_active' which can help re-initialise any UI layers
                // that need a confirm signal (e.g. overlay.js event listeners).
                setTimeout(pushAllConfig, 100);
                setTimeout(() => tx({ from: 'sidepanel', action: 'PING_ACTIVATE' }), 300);
            }
        } else if (!everConnected) {
            setStatus('', 'SELECT MODE & INJECT');
        }

        syncWarn();
    });
}

// -- Hotkey label --------------------------------------------------------------
function hkLabel(hk) {
    if (!hk || !hk.key) return 'None';
    const parts = [];
    if (hk.ctrl) parts.push('Ctrl');
    if (hk.alt) parts.push('Alt');
    if (hk.shift) parts.push('Shift');
    if (hk.meta) parts.push('Meta');
    const NICE = { ' ': 'Space', 'arrowup': '↑', 'arrowdown': '↓', 'arrowleft': '←', 'arrowright': '→', 'tab': 'Tab', 'enter': 'Enter', 'escape': 'Esc' };
    parts.push(NICE[hk.key] || hk.key.toUpperCase());
    return parts.join('+');
}

// -- Main toggle hotkey --------------------------------------------------------
function saveHotkey() {
    chrome.storage.local.set({ hotkey });
    tx({ from: 'sidepanel', action: 'SET_HOTKEY', hotkey });
}
function renderHkVal() { document.getElementById('hk-val').textContent = hkLabel(hotkey); }

const hkRow = document.getElementById('hk-row');
const hkSet = document.getElementById('hk-set');

hkSet.addEventListener('click', () => {
    if (hkCap) { cancelHkCap(); return; }
    hkCap = true; hkRow.classList.add('cap'); hkSet.classList.add('cap'); hkSet.textContent = '…';
    document.getElementById('hk-val').textContent = 'press combo…';
    function onKey(e) {
        e.preventDefault(); e.stopPropagation();
        if (e.key === 'Escape') { cancelHkCap(); done(); return; }
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
        hotkey = { key: e.key.toLowerCase(), ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
        saveHotkey(); renderHkVal(); finishHkCap(); done();
    }
    function done() { document.removeEventListener('keydown', onKey, true); }
    document.addEventListener('keydown', onKey, true);
});
function finishHkCap() { hkCap = false; hkRow.classList.remove('cap'); hkSet.classList.remove('cap'); hkSet.textContent = 'SET'; }
function cancelHkCap() { finishHkCap(); renderHkVal(); }

document.getElementById('hk-clear').addEventListener('click', () => {
    hotkey = null; chrome.storage.local.set({ hotkey: null }); tx({ from: 'sidepanel', action: 'SET_HOTKEY', hotkey: null }); renderHkVal();
});
document.getElementById('hk-reset').addEventListener('click', () => {
    hotkey = { ...DEFAULT_HOTKEY }; saveHotkey(); renderHkVal();
});
document.getElementById('shortcuts-link').addEventListener('click', (e) => {
    e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// -- Gamepad slot --------------------------------------------------------------
document.getElementById('slot-btns').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-slot]'); if (!btn) return;
    slot = parseInt(btn.dataset.slot);
    document.querySelectorAll('[data-slot]').forEach(b => b.classList.toggle('active', parseInt(b.dataset.slot) === slot));
    chrome.storage.local.set({ slot });
    if (injected) tx({ from: 'sidepanel', action: 'SET_SLOT', slot });
});

// -- Controller theme (Visual overlay only) ------------------------------------
document.querySelectorAll('[data-theme]').forEach(btn => {
    btn.addEventListener('click', () => {
        theme = btn.dataset.theme;
        document.querySelectorAll('[data-theme]').forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
        chrome.storage.local.set({ theme });
        if (injected && selMode === 'overlay') tx({ from: 'sidepanel', action: 'SET_THEME', theme });
    });
});

// -- Haptic toggle (Visual overlay only) --------------------------------------
document.getElementById('haptic-toggle').addEventListener('change', (e) => {
    hapticOn = e.target.checked;
    chrome.storage.local.set({ hapticOn });
    if (injected && selMode === 'overlay') tx({ from: 'sidepanel', action: 'SET_HAPTIC_ENABLED', enabled: hapticOn });
});

// -- Opacity sliders -----------------------------------------------------------
function fmtOp(v) { return Math.round(v * 100) + '%'; }

/**
 * Build a single opacity slider row into a target container element.
 * @param {HTMLElement} container
 * @param {'overlay'|'hud'} key
 * @param {string} label
 */
function buildOpRow(container, key, label) {
    container.innerHTML = `
    <div class="op-row">
      <div class="op-top">
        <span class="op-name">${label}</span>
        <span class="op-val" id="opv-${key}">${fmtOp(opacity[key])}</span>
        <button class="ico-btn" id="opr-${key}" title="Reset">↺</button>
      </div>
      <div class="op-ctrl">
        <input class="sl" type="range" id="ops-${key}" min="0.1" max="1.0" step="0.01" value="${opacity[key]}"/>
      </div>
    </div>
  `;
    document.getElementById(`ops-${key}`).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value); opacity[key] = v;
        document.getElementById(`opv-${key}`).textContent = fmtOp(v);
        chrome.storage.local.set({ opacity });
        if (key === 'overlay') tx({ from: 'sidepanel', action: 'SET_OVERLAY_OPACITY', opacity: v });
        if (key === 'hud') tx({ from: 'sidepanel', action: 'SET_HUD_OPACITY', opacity: v });
    });
    document.getElementById(`opr-${key}`).addEventListener('click', () => {
        opacity[key] = DEFAULT_OP[key];
        document.getElementById(`ops-${key}`).value = opacity[key];
        document.getElementById(`opv-${key}`).textContent = fmtOp(opacity[key]);
        chrome.storage.local.set({ opacity });
        if (key === 'overlay') tx({ from: 'sidepanel', action: 'SET_OVERLAY_OPACITY', opacity: opacity[key] });
        if (key === 'hud') tx({ from: 'sidepanel', action: 'SET_HUD_OPACITY', opacity: opacity[key] });
    });
}

function buildOpRows() {
    buildOpRow(opOverlayRow, 'overlay', 'Controller Opacity');
    buildOpRow(opHudRow, 'hud', 'HUD Opacity');
}

// -- Mouse → Joystick settings --------------------------------------------------
function fmt(v, dec) { return dec === 0 ? String(Math.round(v)) : v.toFixed(dec); }

function buildMsRows() {
    msRows.innerHTML = '';
    MS_DEFS.forEach(({ key, label, desc, lo, hi, min, max, step, dec }) => {
        const row = document.createElement('div'); row.className = 'ms-row';
        row.innerHTML = `
      <div class="ms-top">
        <span class="ms-name">${label}</span>
        <span class="ms-val" id="msv-${key}">${fmt(ms[key], dec)}</span>
        <button class="ico-btn" id="msr-${key}" title="Reset">↺</button>
      </div>
      <div class="ms-desc">${desc}</div>
      <div class="ms-ctrl">
        <input class="sl" type="range" id="mss-${key}" min="${min}" max="${max}" step="${step}" value="${ms[key]}"/>
      </div>
      <div class="ms-tips">
        <span class="ms-tip-lo">${lo}</span>
        <span class="ms-tip-hi">${hi}</span>
      </div>
    `;
        msRows.appendChild(row);
        document.getElementById(`mss-${key}`).addEventListener('input', (e) => {
            const v = parseFloat(e.target.value); ms[key] = v;
            document.getElementById(`msv-${key}`).textContent = fmt(v, dec);
            chrome.storage.local.set({ mouseSettings: ms });
            saveToActiveProfile(); // keep active profile in sync (no-op for Default)
            if (actMode === 'mouse') tx({ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: ms });
        });
        document.getElementById(`msr-${key}`).addEventListener('click', () => {
            ms[key] = DEFAULT_MS[key];
            document.getElementById(`mss-${key}`).value = ms[key];
            document.getElementById(`msv-${key}`).textContent = fmt(ms[key], dec);
            chrome.storage.local.set({ mouseSettings: ms });
            saveToActiveProfile(); // keep active profile in sync (no-op for Default)
            if (actMode === 'mouse') tx({ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: ms });
        });
    });

    // -- Circular clamp toggle ----------------------------------------------------
    // Real joysticks are physically round — magnitude can't exceed 1 diagonally.
    // With square clamping (off), the mouse can reach corners (±1, ±1) which is
    // impossible on hardware.  Circular clamp (on, default) normalises to the unit
    // circle, making the mouse behave exactly like a real stick.
    const ccRow = document.createElement('div'); ccRow.className = 'ms-row';
    ccRow.innerHTML = `
    <div class="ms-top">
      <span class="ms-name">Circular Clamp</span>
      <label class="toggle-sw" style="margin-left:auto">
        <input type="checkbox" id="ms-circular" ${ms.circularClamp !== false ? 'checked' : ''}/>
        <div class="toggle-track"></div>
        <div class="toggle-thumb"></div>
      </label>
    </div>
    <div class="ms-desc">Limit RS to unit circle, matching real hardware. Diagonal corners are capped at 0.707.</div>
  `;
    msRows.appendChild(ccRow);
    document.getElementById('ms-circular').addEventListener('change', (e) => {
        ms.circularClamp = e.target.checked;
        chrome.storage.local.set({ mouseSettings: ms });
        saveToActiveProfile();
        if (actMode === 'mouse') tx({ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: ms });
    });
}

// -- Sensitivity curve ---------------------------------------------------------
// -- Preset buttons ------------------------------------------------------------
document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
        curvePreset = btn.dataset.preset;
        document.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === curvePreset));
        if (curvePreset !== 'custom') {
            curvePoints = CURVE_PRESETS[curvePreset].map(p => ({ ...p }));
            pushCurve();
        }
        drawCurve();
    });
});

/** Persist and push current curve points to the active page script. */
function pushCurve() {
    chrome.storage.local.set({ curvePoints, curvePreset });
    saveToActiveProfile(); // keep active profile in sync (no-op for Default)
    if (actMode === 'mouse') tx({ from: 'sidepanel', action: 'SET_CURVE', points: curvePoints });
}

// -- Custom curve editor canvas ------------------------------------------------
const curveCanvas = document.getElementById('curve-canvas');
const curveCtx = curveCanvas?.getContext('2d');
let dragPtIdx = -1;

/** Map canvas pixel → curve [0,1] coordinate. */
function canvasToCurve(px, py) {
    const r = curveCanvas.getBoundingClientRect();
    const PAD = 10;
    return {
        x: Math.max(0, Math.min(1, (px - r.left - PAD) / (r.width - PAD * 2))),
        y: Math.max(0, Math.min(1, 1 - (py - r.top - PAD) / (r.height - PAD * 2))),
    };
}
/** Map curve [0,1] coordinate → canvas pixel. */
function curveToCanvas(x, y) {
    const W = curveCanvas.offsetWidth || 220;
    const H = curveCanvas.offsetHeight || 120;
    const PAD = 10;
    return { px: PAD + x * (W - PAD * 2), py: PAD + (1 - y) * (H - PAD * 2) };
}

/**
 * Evaluate the piecewise Hermite curve at x.
 * Mirrors the algorithm in mouse_mode.js so the preview matches playback exactly.
 * @param {number} x
 * @param {Array<{x:number,y:number}>} pts
 * @returns {number}
 */
function evalCurve(x, pts) {
    if (pts.length < 2) return x;
    if (x <= pts[0].x) return pts[0].y;
    if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].y;
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1].x < x) i++;
    const p0 = pts[i], p1 = pts[i + 1];
    const t = (x - p0.x) / (p1.x - p0.x);
    const d = (p1.y - p0.y) / (p1.x - p0.x);
    const m0 = i > 0
        ? Math.min(Math.max(0, (p1.y - pts[i - 1].y) / (p1.x - pts[i - 1].x) * 0.5 + d * 0.5), 3 * Math.abs(d)) * Math.sign(d)
        : d;
    const m1 = i < pts.length - 2
        ? Math.min(Math.max(0, (pts[i + 2].y - p0.y) / (pts[i + 2].x - p0.x) * 0.5 + d * 0.5), 3 * Math.abs(d)) * Math.sign(d)
        : d;
    const h00 = 2 * t * t * t - 3 * t * t + 1, h10 = t * t * t - 2 * t * t + t;
    const h01 = -2 * t * t * t + 3 * t * t, h11 = t * t * t - t * t;
    const len = p1.x - p0.x;
    return Math.max(0, Math.min(1, h00 * p0.y + h10 * len * m0 + h01 * p1.y + h11 * len * m1));
}

/** Pixel distance from a canvas position to a control point. */
function distToPt(px, py, pt) {
    const { px: cpx, py: cpy } = curveToCanvas(pt.x, pt.y);
    return Math.hypot(px - cpx, py - cpy);
}

/** Draw the curve canvas: grid, reference diagonal, spline, and control dots. */
function drawCurve() {
    if (!curveCtx || !curveCanvas) return;
    const W = curveCanvas.offsetWidth || 220;
    const H = curveCanvas.offsetHeight || 120;
    curveCanvas.width = W; curveCanvas.height = H;
    const PAD = 10;

    curveCtx.clearRect(0, 0, W, H);
    curveCtx.fillStyle = 'rgba(22,27,36,1)'; curveCtx.fillRect(0, 0, W, H);

    // Grid lines
    curveCtx.strokeStyle = 'rgba(255,255,255,0.04)'; curveCtx.lineWidth = 1;
    [0.25, 0.5, 0.75].forEach(t => {
        const { px } = curveToCanvas(t, 0), { py } = curveToCanvas(0, t);
        curveCtx.beginPath(); curveCtx.moveTo(px, PAD); curveCtx.lineTo(px, H - PAD); curveCtx.stroke();
        curveCtx.beginPath(); curveCtx.moveTo(PAD, py); curveCtx.lineTo(W - PAD, py); curveCtx.stroke();
    });

    // Linear reference diagonal (dashed)
    curveCtx.strokeStyle = 'rgba(255,255,255,0.08)'; curveCtx.setLineDash([4, 4]);
    const { px: lx0, py: ly0 } = curveToCanvas(0, 0), { px: lx1, py: ly1 } = curveToCanvas(1, 1);
    curveCtx.beginPath(); curveCtx.moveTo(lx0, ly0); curveCtx.lineTo(lx1, ly1); curveCtx.stroke();
    curveCtx.setLineDash([]);

    // Axis labels
    curveCtx.fillStyle = 'rgba(255,255,255,0.18)'; curveCtx.font = '8px Share Tech Mono,monospace';
    curveCtx.fillText('IN', PAD + 2, H - 2); curveCtx.fillText('OUT', 2, PAD + 8);

    // Spline
    const pts = curvePoints;
    curveCtx.strokeStyle = '#00e5ff'; curveCtx.lineWidth = 2;
    curveCtx.beginPath();
    const STEPS = W - PAD * 2;
    for (let s = 0; s <= STEPS; s++) {
        const x = s / STEPS;
        const y = evalCurve(x, pts);
        const { px, py } = curveToCanvas(x, Math.max(0, Math.min(1, y)));
        if (s === 0) curveCtx.moveTo(px, py); else curveCtx.lineTo(px, py);
    }
    curveCtx.stroke();

    // Control-point dots
    pts.forEach((p, i) => {
        const { px, py } = curveToCanvas(p.x, p.y);
        curveCtx.beginPath(); curveCtx.arc(px, py, 5, 0, Math.PI * 2);
        curveCtx.fillStyle = dragPtIdx === i ? '#f59e0b' : '#00e5ff';
        curveCtx.strokeStyle = '#080a0e'; curveCtx.lineWidth = 2;
        curveCtx.fill(); curveCtx.stroke();
    });
}

// Drag existing point or add new point
curveCanvas?.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    const r = curveCanvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const close = curvePoints.findIndex(p => distToPt(px, py, p) < 9);
    if (close >= 0) {
        dragPtIdx = close; curveCanvas.setPointerCapture(e.pointerId);
        setCurvePreset('custom');
    } else {
        const { x, y } = canvasToCurve(e.clientX, e.clientY);
        curvePoints.push({ x, y });
        curvePoints.sort((a, b) => a.x - b.x);
        clampEndpoints(); pushCurve(); drawCurve();
        setCurvePreset('custom');
    }
    e.preventDefault();
});
curveCanvas?.addEventListener('pointermove', (e) => {
    if (dragPtIdx < 0) return;
    const { x, y } = canvasToCurve(e.clientX, e.clientY);
    const pt = curvePoints[dragPtIdx];
    const isFirst = dragPtIdx === 0, isLast = dragPtIdx === curvePoints.length - 1;
    pt.x = isFirst ? 0 : isLast ? 1 : Math.max(0.01, Math.min(0.99, x));
    pt.y = Math.max(0, Math.min(1, y));
    curvePoints.sort((a, b) => a.x - b.x);
    dragPtIdx = curvePoints.indexOf(pt);
    pushCurve(); drawCurve();
});
curveCanvas?.addEventListener('pointerup', () => { dragPtIdx = -1; });
curveCanvas?.addEventListener('pointercancel', () => { dragPtIdx = -1; });
// Right-click to remove (not endpoints)
curveCanvas?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const r = curveCanvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const i = curvePoints.findIndex(p => distToPt(px, py, p) < 9);
    if (i > 0 && i < curvePoints.length - 1) {
        curvePoints.splice(i, 1); setCurvePreset('custom'); pushCurve(); drawCurve();
    }
});

/** Ensure start and end points are pinned to (0,0) and (1,1). */
function clampEndpoints() {
    if (curvePoints.length >= 1) curvePoints[0].x = 0;
    if (curvePoints.length >= 2) curvePoints[curvePoints.length - 1].x = 1;
}

/** Update the active preset button UI without changing the curve data. */
function setCurvePreset(name) {
    curvePreset = name;
    document.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === name));
}

// -- Keybinding editor ---------------------------------------------------------
function prettyKey(k) {
    if (k === null || k === undefined) return '—';
    if (k === 'lt') return 'RMB'; if (k === 'rt') return 'LMB';
    const MAP = { ' ': 'Space', 'arrowup': '↑', 'arrowdown': '↓', 'arrowleft': '←', 'arrowright': '→', 'shift': 'Shift', 'control': 'Ctrl', 'enter': 'Enter', 'tab': 'Tab', 'escape': 'Esc' };
    return typeof k === 'string' ? (MAP[k] || k.toUpperCase()) : ({ 0: 'LMB', 1: 'MMB', 2: 'RMB' }[k] || `M${k}`);
}
function curLabel(idx) {
    for (const [k, v] of Object.entries(bindings.keyboard)) { if (v === idx) return prettyKey(k); }
    for (const [b, v] of Object.entries(bindings.mouse)) { if ((v === 'lt' ? 'lt' : v === 'rt' ? 'rt' : v) === idx) return prettyKey(Number(b)); }
    return '—';
}
function clearBind(idx) {
    Object.keys(bindings.keyboard).forEach(k => { if (bindings.keyboard[k] === idx) delete bindings.keyboard[k]; });
    Object.keys(bindings.mouse).forEach(b => { if (bindings.mouse[b] === idx) delete bindings.mouse[b]; });
}
function applyBindings() {
    chrome.storage.local.set({ bindings });
    saveToActiveProfile(); // keep active profile in sync (no-op for Default)
    if (actMode === 'mouse') tx({ from: 'sidepanel', action: 'SET_BINDINGS', bindings });
    buildKm();
}
function refreshBRow(row, idx) {
    const d = row.querySelector('[data-kd]'); if (d) d.textContent = curLabel(idx);
}
function startCap(inputId, idx, row) {
    cancelCap(); capId = inputId; row.classList.add('cap');
    const btn = row.querySelector('.bset'); btn.classList.add('cap'); btn.textContent = '…';
    row.querySelector('[data-kd]').textContent = 'press key…';
    function onKey(e) {
        e.preventDefault(); e.stopPropagation();
        if (e.key.toLowerCase() === 'escape') { cancelCap(); done(); return; }
        clearBind(idx); bindings.keyboard[e.key.toLowerCase()] = idx;
        finishBind(row, idx); done();
    }
    function onMouse(e) {
        e.preventDefault(); e.stopPropagation();
        clearBind(idx); bindings.mouse[e.button] = idx;
        finishBind(row, idx); done();
    }
    function done() { document.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onMouse, true); }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onMouse, true);
}
function finishBind(row, idx) {
    capId = null; row.classList.remove('cap');
    const btn = row.querySelector('.bset'); if (btn) { btn.classList.remove('cap'); btn.textContent = 'SET'; }
    refreshBRow(row, idx); applyBindings();
}
function cancelCap() {
    if (!capId) return;
    const row = blEl.querySelector(`[data-rid="${capId}"]`);
    const inp = INPUTS.find(i => i.id === capId);
    if (row && inp) refreshBRow(row, inp.idx);
    if (row) { row.classList.remove('cap'); const b = row.querySelector('.bset'); if (b) { b.classList.remove('cap'); b.textContent = 'SET'; } }
    capId = null;
}
function resetOneBind(idx, row) {
    clearBind(idx);
    for (const [k, v] of Object.entries(DEFAULT_BINDINGS.keyboard)) { if (v === idx) { bindings.keyboard[k] = v; break; } }
    for (const [b, v] of Object.entries(DEFAULT_BINDINGS.mouse)) { if (v === idx) { bindings.mouse[b] = v; break; } }
    refreshBRow(row, idx); applyBindings();
}
function buildBindingEditor() {
    blEl.innerHTML = '';
    INPUTS.forEach(({ id, label, idx }) => {
        const row = document.createElement('div'); row.className = 'br'; row.dataset.rid = id;
        row.innerHTML = `
      <span class="bn" title="${label}">${label}</span>
      <span class="bk" data-kd>${curLabel(idx)}</span>
      <button class="bset" data-set="${id}">SET</button>
      <button class="ico-btn danger" data-clr="${id}" title="Clear">✕</button>
      <button class="ico-btn" data-rst="${id}" title="Reset">↺</button>
    `;
        row.querySelector('[data-set]').addEventListener('click', () => startCap(id, idx, row));
        row.querySelector('[data-clr]').addEventListener('click', () => { clearBind(idx); refreshBRow(row, idx); applyBindings(); });
        row.querySelector('[data-rst]').addEventListener('click', () => resetOneBind(idx, row));
        blEl.appendChild(row);
    });
}
document.getElementById('kb-reset-all').addEventListener('click', () => {
    bindings = JSON.parse(JSON.stringify(DEFAULT_BINDINGS)); buildBindingEditor(); applyBindings();
});

/** Rebuild the keyboard reference table. */
function buildKm() {
    kmEl.innerHTML = '';
    INPUTS.forEach(({ label, idx }) => {
        const r = document.createElement('div'); r.className = 'kmr';
        r.innerHTML = `<span class="kmk">${curLabel(idx)}</span><span class="kml">${label}</span>`;
        kmEl.appendChild(r);
    });
    [['WASD', 'Left Stick'], ['Mouse', 'Right Stick'], ['ESC', 'Exit mode'], ['`', 'Toggle HUD']].forEach(([k, l]) => {
        const r = document.createElement('div'); r.className = 'kmr';
        r.innerHTML = `<span class="kmk">${k}</span><span class="kml">${l}</span>`;
        kmEl.appendChild(r);
    });
}

// -- Preset profiles ------------------------------------------------------------
function captureProfile(name) {
    return { name, bindings: JSON.parse(JSON.stringify(bindings)), ms: { ...ms }, curvePoints: curvePoints.map(p => ({ ...p })), curvePreset };
}
function applyProfileSettings(p) {
    bindings = JSON.parse(JSON.stringify(p.bindings));
    ms = { ...DEFAULT_MS, ...p.ms };
    curvePoints = (p.curvePoints || CURVE_PRESETS.linear).map(pt => ({ ...pt }));
    curvePreset = p.curvePreset || 'linear';
    buildBindingEditor(); buildMsRows();
    setCurvePreset(curvePreset); drawCurve();
    chrome.storage.local.set({ bindings, mouseSettings: ms, curvePoints, curvePreset });
    if (actMode === 'mouse') {
        tx({ from: 'sidepanel', action: 'SET_BINDINGS', bindings });
        tx({ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: ms });
        tx({ from: 'sidepanel', action: 'SET_CURVE', points: curvePoints });
    }
}
function saveProfiles() { chrome.storage.local.set({ profiles, activeProfile }); }

/**
 * Persist current settings back into the active profile (if it is not Default).
 * Called on every binding / mouse / curve change so the profile stays in sync.
 */
function saveToActiveProfile() {
    if (activeProfile === 0) return; // Default is read-only
    const p = profiles[activeProfile];
    if (!p) return;
    p.bindings = JSON.parse(JSON.stringify(bindings));
    p.ms = { ...ms };
    p.curvePoints = curvePoints.map(pt => ({ ...pt }));
    p.curvePreset = curvePreset;
    saveProfiles();
}

function renderPresetList() {
    const list = document.getElementById('preset-list'); if (!list) return;
    list.innerHTML = '';
    profiles.forEach((p, i) => {
        const item = document.createElement('div');
        item.className = 'preset-item' + (i === activeProfile ? ' active' : '');
        item.innerHTML = `<span class="preset-name">${p.name}</span>${i === 0 ? '<span class="preset-tag">default</span>' : ''}`;
        // Clicking a profile item applies it immediately and marks it active
        item.addEventListener('click', () => {
            activeProfile = i;
            applyProfileSettings(p);   // ← apply on click, no separate Apply button
            saveProfiles();
            renderPresetList();
            pushPresetCycle(); // keep content.js in sync with new activeProfile
        });
        list.appendChild(item);
    });
}
// Add New — saves a snapshot of current settings as a brand-new named profile
document.getElementById('preset-save-new').addEventListener('click', () => {
    const name = prompt('New profile name:', `Profile ${profiles.length}`); if (!name) return;
    profiles.push(captureProfile(name.trim())); activeProfile = profiles.length - 1;
    saveProfiles(); renderPresetList(); pushPresetCycle();
});
document.getElementById('preset-delete').addEventListener('click', () => {
    if (activeProfile === 0) { alert('The Default profile cannot be deleted.'); return; }
    if (!confirm(`Delete "${profiles[activeProfile].name}"?`)) return;
    profiles.splice(activeProfile, 1);
    activeProfile = Math.max(0, activeProfile - 1);
    saveProfiles(); renderPresetList(); pushPresetCycle();
});

// -- Preset cycle hotkey -------------------------------------------------------
function renderPresetHkVal() { document.getElementById('preset-hk-val').textContent = hkLabel(presetHotkey); }

/**
 * Generic hotkey capturer factory.
 * @param {Function} onCapture  - called with the captured hotkey object
 * @param {Function} onCancel   - called if Escape is pressed
 * @param {HTMLElement} setBtn
 * @param {HTMLElement} valEl
 * @returns {Function} click handler to start capturing
 */
function makeHkCapturer(onCapture, onCancel, setBtn, valEl) {
    return function start() {
        if (setBtn.classList.contains('cap')) { setBtn.classList.remove('cap'); onCancel(); return; }
        setBtn.classList.add('cap'); valEl.textContent = 'press combo…';
        function onKey(e) {
            e.preventDefault(); e.stopPropagation();
            if (e.key === 'Escape') { setBtn.classList.remove('cap'); onCancel(); document.removeEventListener('keydown', onKey, true); return; }
            if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
            const hk = { key: e.key.toLowerCase(), ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
            setBtn.classList.remove('cap'); onCapture(hk); document.removeEventListener('keydown', onKey, true);
        }
        document.addEventListener('keydown', onKey, true);
    };
}

document.getElementById('preset-hk-set').addEventListener('click',
    makeHkCapturer(
        hk => { presetHotkey = hk; chrome.storage.local.set({ presetHotkey }); renderPresetHkVal(); pushPresetCycle(); },
        () => renderPresetHkVal(),
        document.getElementById('preset-hk-set'),
        document.getElementById('preset-hk-val')
    )
);
document.getElementById('preset-hk-clear').addEventListener('click', () => {
    presetHotkey = null; chrome.storage.local.set({ presetHotkey: null }); renderPresetHkVal(); pushPresetCycle();
});

// In-panel preset cycling
document.addEventListener('keydown', (e) => {
    if (!presetHotkey?.key || selMode !== 'mouse') return;
    if (e.key.toLowerCase() !== presetHotkey.key) return;
    if (!!e.ctrlKey !== presetHotkey.ctrl) return;
    if (!!e.altKey !== presetHotkey.alt) return;
    if (!!e.shiftKey !== presetHotkey.shift) return;
    if (!!e.metaKey !== presetHotkey.meta) return;
    e.preventDefault();
    if (!profiles.length) return;
    activeProfile = (activeProfile + 1) % profiles.length;
    applyProfileSettings(profiles[activeProfile]);
    renderPresetList();
}, true);

// -- Manual Macro Builder -------------------------------------------------------

/**
 * Human-readable description of a macro step's action.
 * @param {MacroStep} step
 * @returns {string}
 */
function stepDesc(step) {
    const a = step?.action;
    if (!a) return '?';
    if (a.button !== undefined) {
        const names = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Sel', 'Sta', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'Home'];
        return `Button ${names[a.button] ?? a.button}`;
    }
    if (a.trigger !== undefined) return `${a.trigger === 6 ? 'LT' : 'RT'} force ${Number(a.value ?? 1).toFixed(2)}`;
    if (a.axis !== undefined) {
        const an = ['LS-X', 'LS-Y', 'RS-X', 'RS-Y'];
        return `Axis ${an[a.axis] ?? a.axis} = ${Number(a.value ?? 0).toFixed(2)}`;
    }
    return 'Unknown';
}

function saveMacros() {
    chrome.storage.local.set({ macros });
    // Push updated hotkey table to content script so in-page hotkeys stay current
    pushMacroHotkeys();
}

function renderMacroList() {
    const list = document.getElementById('macro-list'); if (!list) return;
    list.innerHTML = '';
    if (!macros.length) {
        list.innerHTML = '<div class="macro-empty">No macros yet — press + New.</div>';
        return;
    }
    // Always render ALL macros
    macros.forEach((mac, i) => {
        const item = document.createElement('div');
        item.className = 'macro-item' + (i === selMacro ? ' sel' : '');
        item.innerHTML = `
      <span class="macro-name-lbl">${mac.name}</span>
      <span class="macro-step-count">${mac.steps.length} step${mac.steps.length !== 1 ? 's' : ''}</span>
      ${mac.hotkey ? `<span class="macro-hk-badge">${hkLabel(mac.hotkey)}</span>` : ''}
    `;
        item.addEventListener('click', () => {
            selMacro = i; renderMacroList(); renderStepList(); syncMacroHk();
        });
        list.appendChild(item);
    });
}

function renderStepList() {
    const list = document.getElementById('step-list'); if (!list) return;
    list.innerHTML = '';
    const mac = macros[selMacro]; if (!mac) return;
    if (!mac.steps.length) {
        list.innerHTML = '<div class="macro-empty">No steps — press + Add Step.</div>';
        return;
    }
    mac.steps.forEach((step, i) => {
        const isEditing = i === editingStep;
        const item = document.createElement('div');
        item.className = 'step-item' + (i === selStep ? ' sel' : '') + (isEditing ? ' editing' : '');
        item.innerHTML = `
      <span class="step-num">${i + 1}</span>
      ${step.parallel && i > 0 ? '<span class="step-parallel" title="Parallel">∥</span>' : ''}
      <span class="step-desc">${stepDesc(step)}</span>
      <span class="step-dur">${step.duration}ms</span>
      <span class="step-delay">+${step.delay}ms</span>
      <button class="ico-btn" data-edit-step="${i}" title="Edit">✎</button>
      <button class="ico-btn danger" data-del-step="${i}" title="Remove">✕</button>
      <button class="ico-btn" data-up-step="${i}" title="Move up">↑</button>
      <button class="ico-btn" data-dn-step="${i}" title="Move down">↓</button>
    `;
        item.querySelector('[data-edit-step]').addEventListener('click', e => { e.stopPropagation(); selStep = i; openStepEditor(i); });
        item.querySelector('[data-del-step]').addEventListener('click', e => {
            e.stopPropagation(); mac.steps.splice(i, 1);
            if (editingStep === i) closeStepEditor();
            else if (editingStep > i) editingStep--;
            saveMacros(); renderStepList();
        });
        item.querySelector('[data-up-step]').addEventListener('click', e => {
            e.stopPropagation();
            if (i > 0) { [mac.steps[i - 1], mac.steps[i]] = [mac.steps[i], mac.steps[i - 1]]; saveMacros(); renderStepList(); }
        });
        item.querySelector('[data-dn-step]').addEventListener('click', e => {
            e.stopPropagation();
            if (i < mac.steps.length - 1) { [mac.steps[i + 1], mac.steps[i]] = [mac.steps[i], mac.steps[i + 1]]; saveMacros(); renderStepList(); }
        });
        item.addEventListener('click', () => { selStep = i; renderStepList(); });
        list.appendChild(item);
    });
}

function syncMacroHk() {
    const mac = macros[selMacro];
    document.getElementById('mac-hk-val').textContent = mac ? hkLabel(mac.hotkey) : 'None';
}

// -- Step editor ---------------------------------------------------------------
const stepEditor = document.getElementById('step-editor');
const addStepBtn = document.getElementById('mac-add-step');
const seType = document.getElementById('se-type');
const seBtnRow = document.getElementById('se-btn-row');
const seTrigRow = document.getElementById('se-trig-row');
const seAxisRow = document.getElementById('se-axis-row');

/** Show/hide the correct sub-row based on selected action type. */
function syncEditorRows() {
    const t = seType.value;
    seBtnRow.classList.toggle('hidden', t !== 'button');
    seTrigRow.classList.toggle('hidden', t !== 'trigger');
    seAxisRow.classList.toggle('hidden', t !== 'axis');
}
seType.addEventListener('change', syncEditorRows);

/**
 * Open the step editor.
 * @param {number} editIdx - index to edit, or -1 for a new step
 */
function openStepEditor(editIdx = -1) {
    if (!macros[selMacro]) { alert('Create a macro first (+ New).'); return; }
    editingStep = editIdx;

    const titleEl = document.getElementById('se-title');
    const confirmEl = document.getElementById('se-confirm');

    if (editIdx >= 0) {
        // Edit mode: populate from existing step
        const step = macros[selMacro].steps[editIdx];
        const a = step.action || {};
        titleEl.textContent = '// EDIT STEP';
        confirmEl.textContent = 'Save Step';
        if (a.button !== undefined) { seType.value = 'button'; document.getElementById('se-button').value = a.button; }
        else if (a.trigger !== undefined) { seType.value = 'trigger'; document.getElementById('se-trigger').value = a.trigger; document.getElementById('se-tforce').value = a.value ?? 1; }
        else if (a.axis !== undefined) { seType.value = 'axis'; document.getElementById('se-axis').value = a.axis; document.getElementById('se-avalue').value = a.value ?? 0; }
        document.getElementById('se-duration').value = step.duration ?? 100;
        document.getElementById('se-delay').value = step.delay ?? 0;
        document.getElementById('se-parallel').checked = !!step.parallel;
    } else {
        // Add mode: reset to defaults
        titleEl.textContent = '// ADD STEP';
        confirmEl.textContent = 'Add Step';
        seType.value = 'button';
        document.getElementById('se-button').value = '0';
        document.getElementById('se-duration').value = '100';
        document.getElementById('se-delay').value = '0';
        document.getElementById('se-parallel').checked = false;
    }

    syncEditorRows();
    stepEditor.classList.remove('hidden');
    addStepBtn.style.display = 'none';
}

function closeStepEditor() {
    editingStep = -1;
    stepEditor.classList.add('hidden');
    addStepBtn.style.display = '';
}

addStepBtn.addEventListener('click', () => openStepEditor(-1));
document.getElementById('se-cancel').addEventListener('click', closeStepEditor);

document.getElementById('se-confirm').addEventListener('click', () => {
    const mac = macros[selMacro]; if (!mac) return;
    const type = seType.value;
    const duration = Math.max(10, parseInt(document.getElementById('se-duration').value, 10) || 100);
    const delay = Math.max(0, parseInt(document.getElementById('se-delay').value, 10) || 0);
    const parallel = document.getElementById('se-parallel').checked;
    let action;
    if (type === 'button') action = { button: parseInt(document.getElementById('se-button').value, 10), pressed: true };
    else if (type === 'trigger') action = { trigger: parseInt(document.getElementById('se-trigger').value, 10), value: parseFloat(document.getElementById('se-tforce').value) };
    else action = { axis: parseInt(document.getElementById('se-axis').value, 10), value: parseFloat(document.getElementById('se-avalue').value) };

    if (editingStep >= 0) {
        mac.steps[editingStep] = { action, duration, delay, parallel };
    } else {
        mac.steps.push({ action, duration, delay, parallel });
    }
    saveMacros(); renderStepList(); closeStepEditor();
});

// -- Macro-level controls ------------------------------------------------------
document.getElementById('mac-new').addEventListener('click', () => {
    const name = prompt('Macro name:', `Macro ${macros.length + 1}`); if (!name) return;
    macros.push({ name: name.trim(), steps: [], hotkey: null });
    selMacro = macros.length - 1; selStep = -1;
    closeStepEditor();
    saveMacros(); renderMacroList(); renderStepList(); syncMacroHk();
});

document.getElementById('mac-delete').addEventListener('click', () => {
    if (!macros.length) return;
    if (!confirm(`Delete "${macros[selMacro].name}"?`)) return;
    macros.splice(selMacro, 1);
    selMacro = Math.max(0, selMacro - 1); selStep = -1;
    closeStepEditor();
    saveMacros(); renderMacroList(); renderStepList(); syncMacroHk();
});

document.getElementById('mac-play').addEventListener('click', () => {
    const mac = macros[selMacro]; if (!mac || !mac.steps.length) return;
    macroPlaying = true;
    document.getElementById('mac-play').classList.add('playing');
    tx({ from: 'sidepanel', action: 'PLAY_MACRO', macro: mac });
    // Estimate total sequential duration for the progress indicator
    let total = 0;
    mac.steps.forEach((st, i) => { if (!st.parallel || i === 0) total += (st.duration ?? 0) + (st.delay ?? 0); });
    setTimeout(() => {
        macroPlaying = false;
        document.getElementById('mac-play')?.classList.remove('playing');
    }, total + 300);
});

document.getElementById('mac-stop').addEventListener('click', () => {
    macroPlaying = false;
    document.getElementById('mac-play').classList.remove('playing');
    tx({ from: 'sidepanel', action: 'STOP_MACRO' });
});

// In-panel macro hotkeys
document.addEventListener('keydown', (e) => {
    if (selMode !== 'mouse') return;
    macros.forEach((mac) => {
        if (!mac.hotkey?.key) return;
        if (e.key.toLowerCase() !== mac.hotkey.key) return;
        if (!!e.ctrlKey !== mac.hotkey.ctrl) return;
        if (!!e.altKey !== mac.hotkey.alt) return;
        if (!!e.shiftKey !== mac.hotkey.shift) return;
        if (!!e.metaKey !== mac.hotkey.meta) return;
        e.preventDefault();
        tx({ from: 'sidepanel', action: 'PLAY_MACRO', macro: mac });
    });
}, true);

// Macro hotkey capture
document.getElementById('mac-hk-set').addEventListener('click',
    makeHkCapturer(
        hk => { const mac = macros[selMacro]; if (mac) { mac.hotkey = hk; saveMacros(); syncMacroHk(); renderMacroList(); } },
        () => syncMacroHk(),
        document.getElementById('mac-hk-set'),
        document.getElementById('mac-hk-val')
    )
);
document.getElementById('mac-hk-clear').addEventListener('click', () => {
    const mac = macros[selMacro]; if (!mac) return;
    mac.hotkey = null; saveMacros(); syncMacroHk(); renderMacroList();
});

// -- Sidebar controller --------------------------------------------------------
/** Send a control payload directly from the sidebar controller. */
function sc(p) { tx({ from: 'sidepanel', payload: p }); }

const SC_BTNS = { 'sc-a': 0, 'sc-b': 1, 'sc-x': 2, 'sc-y': 3, 'sc-lb': 4, 'sc-rb': 5, 'sc-sel': 8, 'sc-sta': 9, 'sc-home': 16, 'sc-du': 12, 'sc-dd': 13, 'sc-dl': 14, 'sc-dr': 15 };
Object.entries(SC_BTNS).forEach(([id, idx]) => {
    const el = document.getElementById(id); if (!el) return;
    el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('p'); sc({ button: idx, pressed: true }); });
    el.addEventListener('pointerup', () => { el.classList.remove('p'); sc({ button: idx, pressed: false }); });
    el.addEventListener('pointercancel', () => { el.classList.remove('p'); sc({ button: idx, pressed: false }); });
});

function mkTrig(tid, fid, ti) {
    const t = document.getElementById(tid), f = document.getElementById(fid); let dn = false;
    const vv = cx => { const r = t.getBoundingClientRect(); return Math.max(0, Math.min(1, (cx - r.left) / r.width)); };
    const ap = cx => { const v = vv(cx); f.style.width = (v * 100) + '%'; sc({ trigger: ti, value: v }); };
    const up = () => { if (!dn) return; dn = false; f.style.width = '0%'; sc({ trigger: ti, value: 0 }); };
    t.addEventListener('pointerdown', e => { e.preventDefault(); dn = true; t.setPointerCapture(e.pointerId); ap(e.clientX); });
    t.addEventListener('pointermove', e => { if (dn) ap(e.clientX); });
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', up);
}
mkTrig('sc-lt', 'sc-ltf', 6);
mkTrig('sc-rt', 'sc-rtf', 7);

function mkStick(zid, kid, ax, ay, vid, bi) {
    const z = document.getElementById(zid), k = document.getElementById(kid), v = document.getElementById(vid);
    let act = false, cx, cy, rad, dX, dY, dT, mv;
    const cen = () => { const r = z.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; rad = r.width / 2 - 9; };
    const mv2 = (px, py) => {
        let dx = px - cx, dy = py - cy; const d = Math.hypot(dx, dy);
        if (d > rad) { dx *= rad / d; dy *= rad / d; }
        const nx = dx / rad, ny = dy / rad;
        k.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px))`;
        sc({ axis: ax, value: nx }); sc({ axis: ay, value: ny });
        v.textContent = `${nx.toFixed(2)} · ${ny.toFixed(2)}`;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) mv = true;
    };
    const rel = (px, py) => {
        if (!act) return; act = false;
        if (!mv && Date.now() - dT < 300 && Math.hypot(px - dX, py - dY) < 8) {
            sc({ button: bi, pressed: true }); k.classList.add('p');
            setTimeout(() => { sc({ button: bi, pressed: false }); k.classList.remove('p'); }, 80);
        }
        k.style.transform = 'translate(-50%,-50%)'; sc({ axis: ax, value: 0 }); sc({ axis: ay, value: 0 }); v.textContent = '0.00 · 0.00';
    };
    z.addEventListener('pointerdown', e => { e.preventDefault(); act = true; mv = false; dX = e.clientX; dY = e.clientY; dT = Date.now(); z.setPointerCapture(e.pointerId); cen(); mv2(e.clientX, e.clientY); });
    z.addEventListener('pointermove', e => { if (act) mv2(e.clientX, e.clientY); });
    z.addEventListener('pointerup', e => rel(e.clientX, e.clientY));
    z.addEventListener('pointercancel', e => rel(e.clientX, e.clientY));
}
mkStick('sc-szl', 'sc-skl', 0, 1, 'sc-lv', 10);
mkStick('sc-szr', 'sc-skr', 2, 3, 'sc-rv', 11);

// -- Init ----------------------------------------------------------------------
/**
 * Load all persisted settings from chrome.storage.local, build the UI,
 * then query background for the real injection state of the active tab.
 *
 * Mode is loaded from storage FIRST so the panel always shows the correct
 * sections immediately — before the async GET_STATE response arrives.
 */
chrome.storage.local.get([
    'bindings', 'mouseSettings', 'hotkey', 'opacity', 'slot', 'theme', 'hapticOn',
    'curvePoints', 'curvePreset', 'profiles', 'activeProfile', 'presetHotkey', 'macros',
    'preferredMode',
], (res) => {
    // Restore user preferences
    if (res.bindings) bindings = res.bindings;
    if (res.mouseSettings) ms = { ...DEFAULT_MS, ...res.mouseSettings };
    if (res.hotkey !== undefined) hotkey = res.hotkey;
    if (res.opacity) opacity = { ...DEFAULT_OP, ...res.opacity };
    if (res.slot !== undefined) slot = res.slot;
    if (res.theme) theme = res.theme;
    if (res.hapticOn !== undefined) hapticOn = res.hapticOn;
    if (res.curvePreset) curvePreset = res.curvePreset;
    if (res.curvePoints?.length) curvePoints = res.curvePoints;
    if (res.presetHotkey !== undefined) presetHotkey = res.presetHotkey;
    if (res.macros?.length) macros = res.macros;

    // Restore the selected mode from storage — critical for sync on re-open
    if (res.preferredMode) selMode = res.preferredMode;

    // Profiles: always ensure index 0 is the Default
    if (!res.profiles?.length) {
        profiles = [captureProfile('Default')];
    } else {
        profiles = res.profiles;
        if (profiles[0].name !== 'Default') profiles.unshift(captureProfile('Default'));
    }
    activeProfile = Math.min(res.activeProfile || 0, profiles.length - 1);

    // -- Sync active profile from freshly-loaded individual settings ------------
    // When settings change while the panel is closed (e.g. hotkey-triggered inject
    // then changes made from the page), storage has the latest values but the
    // profile object may lag behind.  Update it now so the profile stays current.
    // Default (index 0) is always read-only.
    if (activeProfile > 0 && profiles[activeProfile]) {
        profiles[activeProfile].bindings = JSON.parse(JSON.stringify(bindings));
        profiles[activeProfile].ms = { ...ms };
        profiles[activeProfile].curvePoints = curvePoints.map(p => ({ ...p }));
        profiles[activeProfile].curvePreset = curvePreset;
        // Persist the corrected profile silently
        chrome.storage.local.set({ profiles });
    }

    // -- Restore UI widgets from stored values ----------------------------------
    document.querySelectorAll('[data-slot]').forEach(b =>
        b.classList.toggle('active', parseInt(b.dataset.slot) === slot)
    );
    document.querySelectorAll('[data-theme]').forEach(b =>
        b.classList.toggle('active', b.dataset.theme === theme)
    );
    document.getElementById('haptic-toggle').checked = hapticOn;
    setCurvePreset(curvePreset);

    // -- Build dynamic sections -------------------------------------------------
    buildOpRows();
    buildMsRows();
    buildBindingEditor();
    renderHkVal();
    renderPresetList();
    renderPresetHkVal();
    renderMacroList();
    renderStepList();
    syncMacroHk();

    // -- Apply the persisted mode (shows correct sections immediately) ----------
    selectMode(selMode, false);
    updateUI(false);

    // -- Query real injection state from background -----------------------------
    // background now pings content script directly, so this returns the
    // true live state even after a SW restart cleared tabState.
    queryState();
});

// -- Re-sync when panel becomes visible ----------------------------------------
// Handles two scenarios:
//   1. Fullscreen: page went fullscreen (sidebar hidden), SW restarted while
//      the sidebar was invisible, then user exited fullscreen.
//   2. Window focus: user switched away and back, SW restarted in the meantime.
// In both cases the panel's in-memory state may be stale; queryState() will
// ping the content script and push config if the gamepad is still active.
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        // Small delay so the browser has finished showing the panel before we send messages
        setTimeout(queryState, 200);
    }
});
