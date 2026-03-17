# Architecture Deep-Dive

This document explains how the five execution contexts of the Virtual Gamepad extension communicate with each other, how state is managed across Chrome's service-worker lifecycle, and why certain design decisions were made.

---

## Execution Contexts

Chrome Manifest V3 extensions run code in distinct, isolated environments. Virtual Gamepad uses five of them:

| Context | File | World | Lifetime |
|---|---|---|---|
| Service Worker | `background.js` | Extension | Ephemeral (~30 s idle before Chrome kills it) |
| Side Panel | `sidepanel.js` | Extension | Lives while the panel is open |
| Isolated Content (start) | `content_start.js` | Isolated | Lives with the page |
| Isolated Content (idle) | `content.js` | Isolated | Lives with the page |
| MAIN world script | `injected.js` | MAIN | Lives with the page |

Additionally, `overlay.js` and `mouse_mode.js` are **page scripts** injected on demand from `content.js` into the MAIN world via a `<script src>` tag.

---

## Why Two Content Scripts?

The extension needs code to run in **two separate phases**:

### `content_start.js` — `document_start`, ISOLATED world

Runs before **any** page script executes. Its only job is to inject `injected.js` into the page's MAIN world via a `<script src>` element.

This timing is critical because game engines (Unity WebGL, Phaser, xCloud, etc.) cache `navigator.getGamepads` on startup. If our patch arrives even one frame late, the engine holds a reference to the native function and ignores our override.

### `content.js` — `document_idle`, ISOLATED world

Runs once the DOM is ready. It acts as a **message bridge** between:
- The extension runtime (chrome.runtime messages from the side panel / background)
- The MAIN world (window.postMessage to/from `injected.js`, `overlay.js`, `mouse_mode.js`)

Content scripts live in an **isolated world** — they share the DOM with the page but have a separate JavaScript heap. They cannot directly call functions defined in the page, and the page cannot call theirs.

---

## Why `<script src>` Instead of `chrome.scripting.executeScript`?

Pages like Xbox Cloud Gaming (xCloud) enforce strict **Content-Security-Policy (CSP)** headers that block inline script execution (`script-src 'self'`). `executeScript` with inline code is treated the same as an inline `<script>` tag and is blocked.

Extension resource URLs (`chrome-extension://`) are always **CSP-exempt**. A `<script src="chrome-extension://...">` tag is allowed even on the most restrictive pages.

---

## MAIN World vs ISOLATED World

```
┌──────────────────────────────────────────────────────────────────────┐
│  Page (MAIN world)                                                   │
│  ┌─────────────┐   ┌──────────────┐   ┌───────────────────────────┐  │
│  │ injected.js │   │  overlay.js  │   │      mouse_mode.js        │  │
│  │ (always)    │   │  (on demand) │   │      (on demand)          │  │
│  └──────┬──────┘   └──────┬───────┘   └──────────────┬────────────┘  │
│         │  window.postMessage ◄──────────────────────┘               │
└─────────┼────────────────────────────────────────────────────────────┘
          │ window.postMessage
┌─────────▼────────────────────────────────────────────────────────────┐
│  ISOLATED world (content scripts)                                    │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │                       content.js                                 ││
│  │  chrome.runtime.onMessage  ◄──►  window.postMessage              ││
│  └──────────────────────────────────────────────────────────────────┘│
└──────────────────────────────────────────────────────────────────────┘
          │ chrome.runtime.sendMessage
┌─────────▼──────────────────┐
│  background.js (SW)        │
│  chrome.runtime.onMessage  │
└─────────┬──────────────────┘
          │ chrome.runtime.sendMessage
┌─────────▼──────────────────┐
│  sidepanel.js              │
│  chrome.runtime.onMessage  │
└────────────────────────────┘
```

---

## Message Flow: Inject Gamepad

Here is the complete flow when the user clicks **Inject** in the side panel:

```
sidepanel.js
  └─► chrome.runtime.sendMessage({ from:'sidepanel', action:'INJECT', mode:'overlay' })

background.js  (onMessage handler)
  ├── updates tabState[tabId].injected = true
  └─► chrome.tabs.sendMessage(tabId, { from:'sidepanel', action:'INJECT', mode:'overlay' })

content.js  (onMessage handler, case 'INJECT')
  ├── calls activateMode('overlay')
  │     └─► injectScript('overlay.js')   ← creates <script src> in DOM
  ├── sets gamepadActive = true
  └── loads all settings from chrome.storage.local
        └─► window.postMessage({ type:'VGPAD_ACTIVATE' })  (200 ms later)
              └─► window.postMessage({ type:'VGPAD_SET_SLOT', ... })  (300 ms later)

injected.js  (window message handler)
  └── VGPAD_ACTIVATE:
        ├── sets active = true
        ├── fires 'gamepadconnected' event
        └─► window.postMessage({ type:'VGPAD_STATUS', data:{ event:'connected' } })

content.js  (window message handler, VGPAD_STATUS)
  └─► chrome.runtime.sendMessage({ from:'content', action:'STATUS', data:{ event:'connected' } })

background.js  (onMessage handler, STATUS)
  ├── updates tabState[tabId].everConnected = true
  └─► chrome.runtime.sendMessage (broadcast to panel)  [HOTKEY_INJECT or STATUS]

sidepanel.js  (onMessage handler)
  └── updates UI status indicator
```

---

## Service Worker Restart Problem

Chrome's MV3 service workers are **ephemeral** — Chrome may terminate them after approximately 30 seconds of inactivity. All in-memory state (`tabState`) is lost on restart.

### Solution: Dual-source state reconstruction

When the side panel opens (or the hotkey fires) and the SW has just restarted:

1. **`preferredMode`** is read from `chrome.storage.local` — this persists across SW restarts.
2. **Live injection state** is obtained by sending `GET_CONTENT_STATE` directly to the content script. Content scripts live with the page (not the SW), so they retain `gamepadActive` and `currentMode` even after a SW restart.
3. **`tabState`** is rebuilt from the content-script response.

This means the SW never has "stale" state — it always queries the content script for ground truth before making inject/remove decisions.

---

## Hotkey Debounce

The extension supports two paths for the toggle hotkey:

1. **`chrome.commands`** — triggered by Chrome's native shortcut system (works even when the page input is captured by the game).
2. **`content.js` keydown listener** — works when the page has focus but Chrome commands might be intercepted.

Both paths can fire for the same keypress, causing a double-toggle bug. This is prevented by a debounce map in `background.js`:

```js
const recentHotkeyToggle = new Map(); // tabId → timestamp

// content.js fires first → records timestamp
recentHotkeyToggle.set(tabId, Date.now());

// chrome.commands fires 0–400 ms later → skips if within window
if (Date.now() - last < 400) return;
```

---

## Settings Persistence

All user preferences are stored in `chrome.storage.local` and loaded fresh each time the panel opens or the gamepad is activated via hotkey:

| Key | Type | Description |
|---|---|---|
| `preferredMode` | `string` | `'overlay'` \| `'sidebar'` \| `'mouse'` |
| `hotkey` | `object` | `{ key, ctrl, alt, shift, meta }` |
| `slot` | `number` | Gamepad slot index 0–3 |
| `bindings` | `object` | `{ keyboard: {...}, mouse: {...} }` |
| `mouseSettings` | `object` | `{ speedMax, moveLerp, momentumDecay, deadZone, circularClamp }` |
| `curvePoints` | `array` | `[{ x, y }]` control points |
| `opacity` | `object` | `{ overlay, hud }` — both in range 0–1 |
| `theme` | `string` | `'xbox'` \| `'ps'` \| `'switch'` |
| `hapticOn` | `boolean` | Haptic feedback enabled |
| `macros` | `array` | Array of `MacroDef` objects |
| `profiles` | `array` | Array of `Profile` objects |
| `activeProfile` | `number` | Index into `profiles` |
| `presetHotkey` | `object\|null` | Profile-cycle hotkey |

---

## overlay.js and mouse_mode.js — On-Demand Injection

These scripts are **not** loaded as content scripts. They are injected as `<script src>` tags by `content.js` when the mode is activated:

```js
function injectScript(filename, onload) {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL(filename);
    s.onload = () => { s.remove(); if (onload) onload(); };
    document.head.appendChild(s);
}
```

They communicate with `content.js` exclusively via `window.postMessage`, using the `VGPAD_*` message type namespace.

A 70 ms gap is introduced when switching modes to allow the outgoing script to clean up its DOM and event listeners before the new script loads.

---

## Shadow DOM Isolation (overlay.js)

The overlay controller attaches to a Shadow DOM root to prevent the game's CSS from leaking into the controller UI and vice versa:

```js
const host = document.createElement('div');
host.id = '__vgpad_overlay_root';
document.body.appendChild(host);
const shadow = host.attachShadow({ mode: 'open' });
```

All styles, buttons, and event listeners live inside the shadow root. The host element uses `pointer-events: none` by default; individual interactive elements set `pointer-events: all`.
