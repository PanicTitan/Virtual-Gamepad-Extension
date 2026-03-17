/**
 * injected.js — Virtual Gamepad API Patch (MAIN world, document_start)
 *
 * Inspired by virtual-gamepad-lib by KW-M:
 *   {@link https://github.com/KW-M/virtual-gamepad-lib}
 *   {@link https://kw-m.github.io/virtual-gamepad-lib/}
 *
 * Must execute before ANY page script runs. Game engines cache navigator.getGamepads
 * on boot — our wrapper must be what they capture, not the native function.
 *
 * Key techniques:
 *   - monkeyPatch via Object.defineProperty on navigator.getGamepads
 *   - PressButton / MoveAxis replace the .buttons/.axes arrays each call
 *   - cloneGamepad produces a plain-object snapshot (xCloud-safe)
 *   - Plain Event + direct .gamepad assignment bypasses Chrome's GamepadEvent
 *     constructor, which silently nullifies non-native Gamepad objects
 *
 * @module injected
 */
(function () {
    if (window.__vgpad_bootstrap) return;
    window.__vgpad_bootstrap = true;

    // -- Constants -------------------------------------------------------------
    const NUM_BUTTONS = 17;
    const NUM_AXES = 4;
    const PRESS_THRESH = 0.1;

    /** @type {number} Current virtual gamepad slot index (0–3, settable at runtime). */
    let GPAD_INDEX = 0;

    /** @type {boolean} Whether the virtual gamepad is active. */
    let active = false;

    // -- Internal gamepad state -------------------------------------------------
    /** @type {object} Mutable internal state mirroring a native Gamepad shape. */
    const eGpad = {
        id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
        index: GPAD_INDEX,
        connected: false,
        mapping: 'standard',
        timestamp: performance.now(),
        buttons: makeButtons(),
        axes: new Array(NUM_AXES).fill(0),
        hapticActuators: [],
        vibrationActuator: null,
    };

    /**
     * Build a fresh all-released buttons array.
     * @returns {Array<{pressed:boolean, value:number, touched:boolean}>}
     */
    function makeButtons() {
        return Array.from({ length: NUM_BUTTONS }, () => ({
            pressed: false, value: 0, touched: false,
        }));
    }

    // -- Haptic proxy ------------------------------------------------------------
    /**
     * Proxy for vibrationActuator that forwards haptic calls to overlay.js via
     * postMessage. The game receives a resolved Promise so it doesn't error.
     *
     * @type {object}
     */
    const hapticProxy = {
        type: 'dual-rumble',
        /**
         * Intercept a haptic effect request and fire a page-level event.
         * @param {string} type   - Effect type (e.g. 'dual-rumble')
         * @param {object} params - Effect parameters (duration, strongMagnitude, weakMagnitude)
         * @returns {Promise<string>}
         */
        playEffect(type, params = {}) {
            window.postMessage({ type: 'VGPAD_HAPTIC', hapticType: type, params }, '*');
            return Promise.resolve('complete');
        },
        reset() { return Promise.resolve('complete'); },
    };

    eGpad.vibrationActuator = hapticProxy;
    eGpad.hapticActuators = [hapticProxy];

    // -- pressButton ------------------------------------------------------------
    /**
     * Press or release one or more buttons.
     * Replaces the entire .buttons array via defineProperty so engines that cache
     * the array reference still see updates.
     *
     * @param {number|number[]} buttonIndex
     * @param {number}          value  - Analog value 0.0–1.0
     */
    function pressButton(buttonIndex, value) {
        const isPressed = value > PRESS_THRESH;
        const state = eGpad.buttons.slice();
        const indexes = Array.isArray(buttonIndex) ? buttonIndex : [buttonIndex | 0];
        for (const i of indexes) {
            if (i >= 0 && i < NUM_BUTTONS) {
                state[i] = { pressed: isPressed, value: Math.max(0, Math.min(1, value)), touched: isPressed };
            }
        }
        Object.defineProperty(eGpad, 'buttons', { value: state, enumerable: true, configurable: true });
        eGpad.timestamp = performance.now();
    }

    // -- moveAxis ---------------------------------------------------------------
    /**
     * Move an analog axis.
     * @param {number} axisIndex - 0=LX, 1=LY, 2=RX, 3=RY
     * @param {number} value     - Clamped to [-1, 1]
     */
    function moveAxis(axisIndex, value) {
        const axes = eGpad.axes.slice();
        axes[axisIndex | 0] = Math.max(-1, Math.min(1, value));
        Object.defineProperty(eGpad, 'axes', { value: axes, enumerable: true, configurable: true });
        eGpad.timestamp = performance.now();
    }

    // -- cloneGamepad -----------------------------------------------------------
    /**
     * Create a plain-object snapshot safe for all game engines.
     * Engines like xCloud use Object.assign() over own-descriptors; this avoids
     * getter-defined properties breaking their iteration.
     *
     * @param {object} original
     * @returns {object|null}
     */
    function cloneGamepad(original) {
        if (!original) return null;
        const clone = {};
        Object.defineProperty(clone, 'axes', {
            value: Array.from(original.axes, Number), enumerable: true, configurable: true,
        });
        Object.defineProperty(clone, 'buttons', {
            value: original.buttons.map(b => b
                ? { pressed: !!b.pressed, value: Number(b.value), touched: !!b.touched }
                : { pressed: false, value: 0, touched: false }),
            enumerable: true, configurable: true,
        });
        for (const key in original) {
            if (key === 'axes' || key === 'buttons') continue;
            Object.defineProperty(clone, key, {
                value: key === 'timestamp' ? performance.now() : original[key],
                enumerable: true, configurable: true,
            });
        }
        return clone;
    }

    /**
     * Reset all buttons and axes to neutral state.
     */
    function resetState() {
        Object.defineProperty(eGpad, 'buttons', { value: makeButtons(), enumerable: true, configurable: true });
        Object.defineProperty(eGpad, 'axes', { value: new Array(NUM_AXES).fill(0), enumerable: true, configurable: true });
        eGpad.timestamp = performance.now();
    }

    // -- Monkey-patch navigator.getGamepads ------------------------------------
    const _native = (navigator.getGamepads || navigator.webkitGetGamepads || (() => [])).bind(navigator);

    /**
     * Replacement for navigator.getGamepads().
     * When active: inserts virtual gamepad at GPAD_INDEX, real gamepads fill other slots.
     * When inactive: pure pass-through.
     * @returns {Array<Gamepad|null>}
     */
    Object.defineProperty(navigator, 'getGamepads', {
        configurable: true, writable: true,
        value: function getGamepads() {
            const native = _native() || [];
            if (!active) return Array.from(native);

            const out = new Array(Math.max(native.length + 1, 4)).fill(null);
            out[GPAD_INDEX] = cloneGamepad(eGpad);

            // Fill other slots with real gamepads, skipping GPAD_INDEX
            let slot = 0;
            for (let i = 0; i < native.length; i++) {
                if (!native[i]) continue;
                while (slot === GPAD_INDEX) slot++;
                out[slot++] = native[i];
            }
            return out;
        },
    });

    // -- fireGamepadEvent -------------------------------------------------------
    /**
     * Dispatch a gamepad lifecycle event.
     * Uses plain Event + direct assignment instead of GamepadEvent because Chrome's
     * GamepadEvent constructor silently nullifies non-native Gamepad instances.
     *
     * @param {'gamepadconnected'|'gamepaddisconnected'} type
     * @param {object} gpad - Gamepad snapshot to attach
     */
    function fireGamepadEvent(type, gpad) {
        const ev = new Event(type);
        ev.gamepad = gpad;
        window.dispatchEvent(ev);
    }

    // -- postMessage command handler --------------------------------------------
    window.addEventListener('message', (e) => {
        if (!e.data) return;
        const { type, payload } = e.data;

        // -- Activate ----------------------------------------------------------
        if (type === 'VGPAD_ACTIVATE') {
            if (active) {
                window.postMessage({ type: 'VGPAD_STATUS', data: { event: 'already_active' } }, '*');
                return;
            }
            active = true; eGpad.connected = true; eGpad.index = GPAD_INDEX;
            resetState();
            fireGamepadEvent('gamepadconnected', cloneGamepad(eGpad));
            window.postMessage({ type: 'VGPAD_STATUS', data: { event: 'connected', id: eGpad.id } }, '*');
            // Brief Start press so engines that need an initial button press acknowledge the pad
            setTimeout(() => { pressButton(9, 1); setTimeout(() => pressButton(9, 0), 32); }, 50);
            return;
        }

        // -- Deactivate --------------------------------------------------------
        if (type === 'VGPAD_REMOVE') {
            if (!active) return;
            active = false; eGpad.connected = false;
            resetState();
            fireGamepadEvent('gamepaddisconnected', cloneGamepad(eGpad));
            window.postMessage({ type: 'VGPAD_STATUS', data: { event: 'disconnected' } }, '*');
            return;
        }

        // -- Change slot -------------------------------------------------------
        if (type === 'VGPAD_SET_SLOT') {
            const newSlot = Math.max(0, Math.min(3, (e.data.slot | 0)));
            if (newSlot === GPAD_INDEX) return;
            const wasActive = active;
            if (wasActive) {
                // Temporarily disconnect from old slot
                active = false; eGpad.connected = false;
                fireGamepadEvent('gamepaddisconnected', cloneGamepad(eGpad));
            }
            GPAD_INDEX = newSlot;
            eGpad.index = GPAD_INDEX;
            if (wasActive) {
                // Reconnect on new slot
                active = true; eGpad.connected = true;
                resetState();
                fireGamepadEvent('gamepadconnected', cloneGamepad(eGpad));
                window.postMessage({ type: 'VGPAD_STATUS', data: { event: 'connected', id: eGpad.id } }, '*');
            }
            return;
        }

        // -- Apply control input -----------------------------------------------
        if (type === 'VGPAD_CONTROL') {
            if (!active || !payload) return;
            if (payload.button !== undefined) pressButton(payload.button, payload.pressed ? 1.0 : 0.0);
            if (payload.axis !== undefined) moveAxis(payload.axis, payload.value);
            if (payload.trigger !== undefined) pressButton(payload.trigger, payload.value);
            if (payload.reset) resetState();
        }
    });

    console.log('[VGPad] 🔌 API patch ready (document_start)');
})();
