# Message API Reference

This document lists every message that flows between the five execution contexts of the Virtual Gamepad extension.

---

## Message Namespaces

| Namespace | Direction | Transport |
|---|---|---|
| `from: 'sidepanel'` | Side panel → Background → Content | `chrome.runtime.sendMessage` |
| `from: 'content'` | Content → Background → Side panel | `chrome.runtime.sendMessage` |
| `from: 'background'` | Background → Side panel (broadcast) | `chrome.runtime.sendMessage` |
| `VGPAD_*` | Content ↔ MAIN world | `window.postMessage` |

---

## Side Panel → Background (`from: 'sidepanel'`)

These messages are sent from `sidepanel.js` and handled by `background.js`. Most are relayed to `content.js` via `chrome.tabs.sendMessage`.

### `GET_STATE`
Request the full current state for the active tab. The background pings the content script for live data before responding.

**Request:** `{ from: 'sidepanel', action: 'GET_STATE' }`

**Response:** `{ tabId, state: { injected, mode, everConnected } }`

---

### `SET_PREFERRED_MODE`
Persist the user's selected mode to `chrome.storage.local` and update `tabState`.

**Request:** `{ from: 'sidepanel', action: 'SET_PREFERRED_MODE', mode: string }`

**Response:** `{ status: 'ok' }`

---

### `INJECT`
Activate the virtual gamepad in the current tab using the given mode.

**Request:** `{ from: 'sidepanel', action: 'INJECT', mode: 'overlay' | 'sidebar' | 'mouse' }`

**Relay:** Forwarded to `content.js` in the active tab.

---

### `REMOVE`
Deactivate the virtual gamepad and clean up all injected UI.

**Request:** `{ from: 'sidepanel', action: 'REMOVE' }`

**Relay:** Forwarded to `content.js`.

---

### `SET_MODE`
Switch the active mode without toggling the gamepad off/on.

**Request:** `{ from: 'sidepanel', action: 'SET_MODE', mode: string }`

**Relay:** Forwarded to `content.js`.

---

### `GET_CONTENT_STATE`
Query the content script's live gamepad state directly. Used by `background.js` internally during `GET_STATE` to survive service-worker restarts.

**Response from content:** `{ mode: string | null, gamepadActive: boolean }`

---

### `SET_BINDINGS`
Push updated key/mouse bindings to `mouse_mode.js`.

**Request:** `{ from: 'sidepanel', action: 'SET_BINDINGS', bindings: object }`

---

### `SET_MOUSE_SETTINGS`
Push updated joystick sensitivity settings to `mouse_mode.js`.

**Request:** `{ from: 'sidepanel', action: 'SET_MOUSE_SETTINGS', settings: object }`

---

### `SET_CURVE`
Push updated sensitivity curve control points to `mouse_mode.js`.

**Request:** `{ from: 'sidepanel', action: 'SET_CURVE', points: Array<{x, y}> }`

---

### `SET_OVERLAY_OPACITY`
Set the opacity of the overlay controller.

**Request:** `{ from: 'sidepanel', action: 'SET_OVERLAY_OPACITY', opacity: number }`

---

### `SET_HUD_OPACITY`
Set the opacity of the KB+Mouse HUD.

**Request:** `{ from: 'sidepanel', action: 'SET_HUD_OPACITY', opacity: number }`

---

### `SET_HOTKEY`
Update the in-page toggle hotkey stored in `content.js`.

**Request:** `{ from: 'sidepanel', action: 'SET_HOTKEY', hotkey: object }`

---

### `PING_ACTIVATE`
Re-send `VGPAD_ACTIVATE` to synchronise `injected.js` state when the side panel is re-opened while the gamepad is already active.

**Request:** `{ from: 'sidepanel', action: 'PING_ACTIVATE' }`

---

### `SET_MACRO_HOTKEYS`
Push the current macro hotkey definitions to `content.js` so macros fire while the game page is focused.

**Request:** `{ from: 'sidepanel', action: 'SET_MACRO_HOTKEYS', defs: Array<{ hotkey, macro }> }`

---

### `SET_PRESET_CYCLE`
Push the preset cycle hotkey and full profile list to `content.js`.

**Request:** `{ from: 'sidepanel', action: 'SET_PRESET_CYCLE', hotkey: object|null, profiles: array, activeProfile: number }`

---

### `SET_SLOT`
Change the gamepad slot (0–3) at runtime.

**Request:** `{ from: 'sidepanel', action: 'SET_SLOT', slot: number }`

---

### `SET_THEME`
Apply a new face-button theme to the overlay controller.

**Request:** `{ from: 'sidepanel', action: 'SET_THEME', theme: 'xbox' | 'ps' | 'switch' }`

---

### `SET_HAPTIC_ENABLED`
Enable or disable the haptic feedback indicator.

**Request:** `{ from: 'sidepanel', action: 'SET_HAPTIC_ENABLED', enabled: boolean }`

---

### `PLAY_MACRO`
Trigger immediate macro playback in the content script.

**Request:** `{ from: 'sidepanel', action: 'PLAY_MACRO', macro: MacroDef }`

---

### `STOP_MACRO`
Cancel any currently-playing macro.

**Request:** `{ from: 'sidepanel', action: 'STOP_MACRO' }`

---

## Content → Background (`from: 'content'`)

### `HOTKEY_TOGGLE`
Fired when the user presses the in-page toggle hotkey. Includes live state so `background.js` can make the correct inject/remove decision even after a service-worker restart.

**Message:** `{ from: 'content', action: 'HOTKEY_TOGGLE', data: { gamepadActive, currentMode } }`

---

### `MODE_CHANGED`
Fired whenever the active UI mode changes, keeping `tabState` in real-time sync.

**Message:** `{ from: 'content', action: 'MODE_CHANGED', data: { mode: string } }`

---

### `PROFILE_CYCLED`
Fired when the user presses the preset cycle hotkey while the game page is focused.

**Message:** `{ from: 'content', action: 'PROFILE_CYCLED', data: { activeProfile: number } }`

---

### `STATUS`
Reports gamepad lifecycle events from `injected.js` (via `window.postMessage` → `content.js` → `chrome.runtime`).

**Message:** `{ from: 'content', action: 'STATUS', data: { event: 'connected' | 'disconnected' | 'already_active', id?: string } }`

---

## Background → Side Panel (broadcasts, `from: 'background'`)

These are sent with `chrome.runtime.sendMessage` (no specific tab target) and received by `sidepanel.js`.

| Action | Description |
|---|---|
| `TAB_CHANGED` | User switched tabs. Data: `{ tabId }` |
| `TAB_NAVIGATED` | Page navigated / reloaded. Data: `{ tabId }` |
| `HOTKEY_INJECT` | Hotkey caused an inject. Data: `{ mode }` |
| `HOTKEY_REMOVE` | Hotkey caused a removal. Data: `{}` |
| `STATUS` | Relayed from content. Data: `{ event, id? }` |
| `PROFILE_CYCLED` | Relayed from content. Data: `{ activeProfile }` |

---

## MAIN World Messages (`VGPAD_*`) via `window.postMessage`

These messages cross the ISOLATED ↔ MAIN world boundary using `window.postMessage`. They are processed by `injected.js`, `overlay.js`, and `mouse_mode.js`.

### Content → MAIN world (commands)

| Type | Payload | Description |
|---|---|---|
| `VGPAD_ACTIVATE` | — | Connect the virtual gamepad and fire `gamepadconnected` |
| `VGPAD_REMOVE` | — | Disconnect and fire `gamepaddisconnected` |
| `VGPAD_CONTROL` | `{ button?, axis?, trigger?, pressed?, value?, reset? }` | Apply a single input change |
| `VGPAD_SET_SLOT` | `{ slot: number }` | Change gamepad slot (0–3) |
| `VGPAD_OVERLAY_REMOVE` | — | Signal `overlay.js` to tear itself down |
| `VGPAD_MOUSE_REMOVE` | — | Signal `mouse_mode.js` to tear itself down |
| `VGPAD_SET_BINDINGS` | `{ bindings: object }` | Update key/mouse bindings in `mouse_mode.js` |
| `VGPAD_SET_MOUSE_SETTINGS` | `{ settings: object }` | Update joystick settings in `mouse_mode.js` |
| `VGPAD_SET_CURVE` | `{ points: Array<{x,y}> }` | Update sensitivity curve in `mouse_mode.js` |
| `VGPAD_SET_OVERLAY_OPACITY` | `{ opacity: number }` | Set overlay transparency |
| `VGPAD_SET_HUD_OPACITY` | `{ opacity: number }` | Set HUD transparency |
| `VGPAD_SET_THEME` | `{ theme: string }` | Apply controller skin |
| `VGPAD_SET_HAPTIC_ENABLED` | `{ enabled: boolean }` | Toggle haptic indicator |

### MAIN world → Content (events)

| Type | Data | Description |
|---|---|---|
| `VGPAD_STATUS` | `{ event, id? }` | Gamepad lifecycle event from `injected.js` |
| `VGPAD_HAPTIC` | `{ hapticType, params }` | Haptic effect intercepted by the proxy |
| `VGPAD_OVERLAY_REMOVED` | — | `overlay.js` has finished tearing down |
| `VGPAD_MOUSE_REMOVED` | — | `mouse_mode.js` has finished tearing down |

---

## `VGPAD_CONTROL` Payload Formats

The `VGPAD_CONTROL` message accepts three mutually exclusive sub-types:

### Button
```json
{ "button": 0, "pressed": true }
```
`button` is the Gamepad API button index (0–16). `pressed` is a boolean; the value is set to `1.0` or `0.0` accordingly.

### Trigger
```json
{ "trigger": 6, "value": 0.85 }
```
Triggers are buttons 6 (LT) and 7 (RT) but accept an analog `value` in `[0, 1]`.

### Axis
```json
{ "axis": 0, "value": -0.5 }
```
Axes are `0=LX`, `1=LY`, `2=RX`, `3=RY`. Value range is `[-1, 1]`.

### Reset
```json
{ "reset": true }
```
Resets all buttons and axes to their neutral (unpressed / zero) state.
