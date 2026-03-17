/**
 * content.js — Isolated-world bridge (document_idle)
 *
 * Bridges messages between the side panel (chrome.runtime) and injected page
 * scripts (window.postMessage). Runs in the ISOLATED world.
 *
 * @module content
 */

let currentMode = null;
let gamepadActive = false;
let pendingModeTimer = null;

/** @type {{ key:string, ctrl:boolean, alt:boolean, shift:boolean, meta:boolean }|null} */
let hotkey = null;

/**
 * Macro hotkey definitions pushed from the side panel.
 * @type {Array<{ hotkey: object, macro: object }>}
 */
let macroHotkeys = [];

/**
 * Preset cycle hotkey + profile data, pushed from sidepanel.
 * Allows profile cycling to work while the page is focused (sidebar not focused).
 */
let presetHotkey = null;
let presetProfiles = [];     // full profiles array
let presetActive = 0;      // current active profile index

// -- Load hotkey + preset cycle from storage -----------------------------------
chrome.storage.local.get(['hotkey', 'macros', 'presetHotkey', 'profiles', 'activeProfile'], (res) => {
    if (res.hotkey !== undefined) hotkey = res.hotkey;
    if (Array.isArray(res.macros)) {
        macroHotkeys = res.macros
            .filter(m => m.hotkey?.key)
            .map(m => ({ hotkey: m.hotkey, macro: m }));
    }
    if (res.presetHotkey !== undefined) presetHotkey = res.presetHotkey;
    if (Array.isArray(res.profiles)) presetProfiles = res.profiles;
    if (res.activeProfile !== undefined) presetActive = res.activeProfile;
});

// -- Mode tracking helper -------------------------------------------------------
/**
 * Update the current active UI mode and notify the background so tabState
 * stays accurate across SW restarts.
 * @param {string|null} mode - 'overlay' | 'sidebar' | 'mouse' | null
 */
function setCurrentMode(mode) {
    currentMode = mode;
    if (mode !== null) {
        chrome.runtime.sendMessage({
            from: 'content', action: 'MODE_CHANGED', data: { mode }
        }).catch(() => { }); // panel may not be open — that's fine
    }
}

// -- In-page toggle hotkey -----------------------------------------------------
document.addEventListener('keydown', (e) => {
    // -- Toggle gamepad on/off --------------------------------------------------
    if (hotkey?.key) {
        if (e.key.toLowerCase() === hotkey.key &&
            !!e.ctrlKey === hotkey.ctrl &&
            !!e.altKey === hotkey.alt &&
            !!e.shiftKey === hotkey.shift &&
            !!e.metaKey === hotkey.meta) {
            e.preventDefault(); e.stopImmediatePropagation();
            // Include live state so background can make the right toggle decision
            // even after a SW restart that wiped tabState.
            chrome.runtime.sendMessage({
                from: 'content',
                action: 'HOTKEY_TOGGLE',
                data: { gamepadActive, currentMode }
            }).catch(() => { });
            return;
        }
    }

    // -- Macro hotkeys (fire while page is focused) -----------------------------
    if (gamepadActive) {
        for (const def of macroHotkeys) {
            const hk = def.hotkey;
            if (!hk?.key) continue;
            if (e.key.toLowerCase() !== hk.key) continue;
            if (!!e.ctrlKey !== hk.ctrl) continue;
            if (!!e.altKey !== hk.alt) continue;
            if (!!e.shiftKey !== hk.shift) continue;
            if (!!e.metaKey !== hk.meta) continue;
            e.preventDefault(); e.stopImmediatePropagation();
            playMacro(def.macro);
            break;
        }

        // -- Preset profile cycle hotkey (fire while page is focused) ------------
        if (presetHotkey?.key && presetProfiles.length > 1) {
            if (e.key.toLowerCase() === presetHotkey.key &&
                !!e.ctrlKey === presetHotkey.ctrl &&
                !!e.altKey === presetHotkey.alt &&
                !!e.shiftKey === presetHotkey.shift &&
                !!e.metaKey === presetHotkey.meta) {
                e.preventDefault(); e.stopImmediatePropagation();
                presetActive = (presetActive + 1) % presetProfiles.length;
                const p = presetProfiles[presetActive];
                if (p) {
                    // Persist the new active index
                    chrome.storage.local.set({ activeProfile: presetActive });
                    // Push the profile's settings directly to the page
                    if (p.bindings) window.postMessage({ type: 'VGPAD_SET_BINDINGS', bindings: p.bindings }, '*');
                    if (p.ms) window.postMessage({ type: 'VGPAD_SET_MOUSE_SETTINGS', settings: p.ms }, '*');
                    if (p.curvePoints?.length) window.postMessage({ type: 'VGPAD_SET_CURVE', points: p.curvePoints }, '*');
                    // Notify the panel (if open) so it can update its UI
                    chrome.runtime.sendMessage({
                        from: 'content',
                        action: 'PROFILE_CYCLED',
                        data: { activeProfile: presetActive },
                    }).catch(() => { });
                }
                return;
            }
        }
    }
}, true);

// -- Script injection -----------------------------------------------------------
function injectScript(filename, onload) {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL(filename);
    s.onload = () => { s.remove(); if (onload) onload(); };
    s.onerror = () => { s.remove(); console.error('[VGPad] inject failed:', filename); };
    (document.head || document.documentElement).appendChild(s);
}

// -- Mode management ------------------------------------------------------------
function signalCurrentUIRemove() {
    if (currentMode === 'overlay') window.postMessage({ type: 'VGPAD_OVERLAY_REMOVE' }, '*');
    if (currentMode === 'mouse') window.postMessage({ type: 'VGPAD_MOUSE_REMOVE' }, '*');
}

/**
 * Switch to a new UI mode. A 70 ms gap lets the old overlay clean up.
 * Uses setCurrentMode() so background tabState is kept up-to-date.
 * @param {string} mode - 'overlay' | 'sidebar' | 'mouse'
 */
function activateMode(mode) {
    if (pendingModeTimer !== null) { clearTimeout(pendingModeTimer); pendingModeTimer = null; }
    signalCurrentUIRemove();
    currentMode = null; // clear immediately (don't notify — avoid transient null broadcast)
    pendingModeTimer = setTimeout(() => {
        pendingModeTimer = null;
        if (mode === 'overlay') { injectScript('overlay.js'); setCurrentMode('overlay'); }
        else if (mode === 'mouse') { injectScript('mouse_mode.js'); setCurrentMode('mouse'); }
        else if (mode === 'sidebar') { setCurrentMode('sidebar'); }
    }, 70);
}

// -- Macro playback -------------------------------------------------------------
let macroTimers = [];

function releaseAction(action) {
    if (!action) return;
    let rel = null;
    if (action.button !== undefined) rel = { button: action.button, pressed: false };
    if (action.trigger !== undefined) rel = { trigger: action.trigger, value: 0 };
    if (action.axis !== undefined) rel = { axis: action.axis, value: 0 };
    if (rel) window.postMessage({ type: 'VGPAD_CONTROL', payload: rel }, '*');
}

function playMacro(macro) {
    stopMacro();
    if (!macro || !Array.isArray(macro.steps) || !macro.steps.length) return;
    let cursor = 0;
    macro.steps.forEach((step, i) => {
        const action = step.action || {};
        const duration = Math.max(10, step.duration ?? 100);
        const delay = Math.max(0, step.delay ?? 0);
        const parallel = !!step.parallel && i > 0;
        const startAt = parallel
            ? (cursor - (macro.steps[i - 1].duration ?? 100) - (macro.steps[i - 1].delay ?? 0))
            : cursor;
        const clampedStart = Math.max(0, startAt);
        macroTimers.push(setTimeout(() => {
            window.postMessage({ type: 'VGPAD_CONTROL', payload: action }, '*');
        }, clampedStart));
        macroTimers.push(setTimeout(() => {
            releaseAction(action);
        }, clampedStart + duration));
        if (!parallel) cursor += duration + delay;
    });
}

function stopMacro() {
    macroTimers.forEach(clearTimeout);
    macroTimers = [];
}

// -- Message listener -----------------------------------------------------------
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.from !== 'sidepanel') return;

    switch (message.action) {

        // -- GET_CONTENT_STATE: direct live-state query from background ----------
        // Called by background.js during GET_STATE to get accurate state even
        // after a SW restart. Responds synchronously.
        case 'GET_CONTENT_STATE':
            sendResponse({ mode: currentMode, gamepadActive });
            break;

        case 'INJECT': {
            const injectMode = message.mode || 'overlay';
            activateMode(injectMode);
            gamepadActive = true;

            // Load ALL settings from storage and push them to the page.
            // This ensures the correct slot, opacity, theme, bindings, mouse settings,
            // curve, and macro hotkeys are applied even when the panel is closed
            // (e.g. hotkey-triggered inject where the panel never received INJECT).
            chrome.storage.local.get([
                'hotkey', 'slot', 'bindings', 'mouseSettings', 'curvePoints',
                'opacity', 'theme', 'hapticOn', 'macros',
                'presetHotkey', 'profiles', 'activeProfile',
            ], (res) => {
                // Refresh in-content state from storage
                if (res.hotkey !== undefined) hotkey = res.hotkey;
                if (res.presetHotkey !== undefined) presetHotkey = res.presetHotkey;
                if (Array.isArray(res.profiles)) presetProfiles = res.profiles;
                if (res.activeProfile !== undefined) presetActive = res.activeProfile;
                if (Array.isArray(res.macros)) {
                    macroHotkeys = res.macros.filter(m => m.hotkey?.key).map(m => ({ hotkey: m.hotkey, macro: m }));
                }

                // VGPAD_ACTIVATE fires after the mode script has loaded (200 ms)
                setTimeout(() => {
                    window.postMessage({ type: 'VGPAD_ACTIVATE' }, '*');
                    // Push all persisted settings 100 ms after activate
                    setTimeout(() => {
                        if (res.slot !== undefined)
                            window.postMessage({ type: 'VGPAD_SET_SLOT', slot: res.slot }, '*');

                        if (injectMode === 'mouse') {
                            if (res.bindings)
                                window.postMessage({ type: 'VGPAD_SET_BINDINGS', bindings: res.bindings }, '*');
                            if (res.mouseSettings)
                                window.postMessage({ type: 'VGPAD_SET_MOUSE_SETTINGS', settings: res.mouseSettings }, '*');
                            if (res.curvePoints?.length)
                                window.postMessage({ type: 'VGPAD_SET_CURVE', points: res.curvePoints }, '*');
                            if (res.opacity?.hud !== undefined)
                                window.postMessage({ type: 'VGPAD_SET_HUD_OPACITY', opacity: res.opacity.hud }, '*');
                        } else {
                            if (res.opacity?.overlay !== undefined)
                                window.postMessage({ type: 'VGPAD_SET_OVERLAY_OPACITY', opacity: res.opacity.overlay }, '*');
                            if (injectMode === 'overlay') {
                                if (res.theme)
                                    window.postMessage({ type: 'VGPAD_SET_THEME', theme: res.theme }, '*');
                                if (res.hapticOn !== undefined)
                                    window.postMessage({ type: 'VGPAD_SET_HAPTIC_ENABLED', enabled: res.hapticOn }, '*');
                            }
                        }
                    }, 100);
                }, 200);
            });

            sendResponse({ status: 'activating' });
            break;
        }

        case 'SET_MODE':
            if (!gamepadActive) { sendResponse({ status: 'not_active' }); break; }
            activateMode(message.mode);
            sendResponse({ status: 'mode_set' });
            break;

        case 'SET_BINDINGS':
            if (currentMode === 'mouse')
                window.postMessage({ type: 'VGPAD_SET_BINDINGS', bindings: message.bindings }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_MOUSE_SETTINGS':
            if (currentMode === 'mouse')
                window.postMessage({ type: 'VGPAD_SET_MOUSE_SETTINGS', settings: message.settings }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_CURVE':
            if (currentMode === 'mouse')
                window.postMessage({ type: 'VGPAD_SET_CURVE', points: message.points }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_OVERLAY_OPACITY':
            window.postMessage({ type: 'VGPAD_SET_OVERLAY_OPACITY', opacity: message.opacity }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_HUD_OPACITY':
            window.postMessage({ type: 'VGPAD_SET_HUD_OPACITY', opacity: message.opacity }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_HOTKEY':
            hotkey = message.hotkey;
            sendResponse({ status: 'ok' });
            break;

        case 'PING_ACTIVATE':
            // Panel re-opened and found gamepad active via background state.
            // Post VGPAD_ACTIVATE so injected.js fires 'already_active', which
            // causes the panel to call pushAllConfig() and fully sync all settings.
            window.postMessage({ type: 'VGPAD_ACTIVATE' }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_MACRO_HOTKEYS':
            macroHotkeys = Array.isArray(message.defs) ? message.defs : [];
            sendResponse({ status: 'ok' });
            break;

        // SET_PRESET_CYCLE: sidepanel pushes the preset cycle hotkey + full profile
        // list so the page can cycle profiles even when the sidebar is not focused.
        case 'SET_PRESET_CYCLE':
            presetHotkey = message.hotkey || null;
            presetProfiles = Array.isArray(message.profiles) ? message.profiles : [];
            presetActive = message.activeProfile ?? 0;
            sendResponse({ status: 'ok' });
            break;

        case 'SET_SLOT':
            window.postMessage({ type: 'VGPAD_SET_SLOT', slot: message.slot }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_THEME':
            window.postMessage({ type: 'VGPAD_SET_THEME', theme: message.theme }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'SET_HAPTIC_ENABLED':
            window.postMessage({ type: 'VGPAD_SET_HAPTIC_ENABLED', enabled: message.enabled }, '*');
            sendResponse({ status: 'ok' });
            break;

        case 'PLAY_MACRO':
            if (gamepadActive) playMacro(message.macro);
            sendResponse({ status: 'ok' });
            break;

        case 'STOP_MACRO':
            stopMacro();
            sendResponse({ status: 'ok' });
            break;

        case 'REMOVE':
            if (pendingModeTimer !== null) { clearTimeout(pendingModeTimer); pendingModeTimer = null; }
            stopMacro();
            signalCurrentUIRemove();
            currentMode = null;
            gamepadActive = false;
            window.postMessage({ type: 'VGPAD_REMOVE' }, '*');
            sendResponse({ status: 'removed' });
            break;

        default:
            if (message.payload !== undefined)
                window.postMessage({ type: 'VGPAD_CONTROL', payload: message.payload }, '*');
            sendResponse({ status: 'ok' });
    }
});

// -- Page → side panel ----------------------------------------------------------
window.addEventListener('message', (e) => {
    if (!e.data) return;
    const { type } = e.data;
    if (type === 'VGPAD_STATUS') chrome.runtime.sendMessage({ from: 'content', action: 'STATUS', data: e.data.data }).catch(() => { });
    if (type === 'VGPAD_OVERLAY_REMOVED') currentMode = null;
    if (type === 'VGPAD_MOUSE_REMOVED') currentMode = null;
});
