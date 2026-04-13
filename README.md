# 🎮 Virtual Gamepad — Chrome Extension

<div align="center">

![Version](https://img.shields.io/badge/version-17.0.0-blue?style=flat-square)
![Manifest](https://img.shields.io/badge/Manifest-V3-green?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-orange?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Chrome%20%7C%20Edge-lightgrey?style=flat-square)

**Inject a fully functional virtual Xbox-style gamepad into any webpage — no hardware required.**

Games that read `navigator.getGamepads()` will see a connected controller, enabling gameplay on xCloud, itch.io, browser games, and more.

*Inspired by [virtual-gamepad-lib by KW-M](https://github.com/KW-M/virtual-gamepad-lib)*

</div>

---

## ✨ Features at a Glance

| Feature | Description |
|---|---|
| 🖥️ **Visual Overlay** | Floating in-page controller — drag anywhere, minimize, or close |
| 📌 **Sidebar Mode** | Control from Chrome's side panel, zero in-page footprint |
| ⌨️ **KB + Mouse Mode** | WASD = left stick, mouse = right stick, fully remappable |
| 🎨 **Controller Themes** | Xbox, PlayStation, and Nintendo Switch button skins |
| 📳 **Haptic Feedback** | Visual rumble indicator when games trigger vibration |
| 🔧 **Macro System** | Record multi-step input sequences and fire them with a hotkey |
| 📋 **Preset Profiles** | Named snapshots of all settings, cycle them mid-game |
| 📈 **Sensitivity Curves** | Linear, Expo, S-Curve, or custom control-point editor |
| 🔢 **Gamepad Slot** | Choose which slot (1–4) the virtual controller occupies |
| ⚡ **Hotkey Toggle** | `Alt+Shift+G` (default) works even while the game is focused |

---

## 📸 Showcase

<div align="center">

### Visual Mode
| Disabled | Enabled |
| :---: | :---: |
| ![Visual Mode Disabled](showcase/visual-mode-disabled.png) | ![Visual Mode Enabled](showcase/visual-mode-enabled.png) |

### Sidebar & KB+Mouse
| Sidebar Mode | KB+Mouse (1/4) | KB+Mouse (2/4) |
| :---: | :---: | :---: |
| ![Sidebar](showcase/sidebar-mode.png) | ![KB 01](showcase/mouse-keyboard-part-01.png) | ![KB 02](showcase/mouse-keyboard-part-02.png) |

| KB+Mouse (3/4) | KB+Mouse (4/4) |
| :---: | :---: |
| ![KB 03](showcase/mouse-keyboard-part-03.png) | ![KB 04](showcase/mouse-keyboard-part-04.png) |

</div>

---

## 🚀 Installation

> The extension is loaded manually as an **unpacked extension** (Developer Mode).

1. Download or clone this repository.
2. Open Chrome/Edge and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the repository root folder.
5. **Refresh the game page** — the API patch runs at page start and must be present before the game engine initialises.

> ⚠️ The extension injects `injected.js` at `document_start`. If you load the extension after a game tab is already open, you must refresh that tab for the gamepad patch to take effect.

---

## 🕹️ Modes

### 🖥️ Visual Overlay
A floating, draggable controller rendered directly on the game page using a Shadow DOM so it never conflicts with the game's own CSS.

- Drag from the title bar to reposition
- Minimize to collapse to a compact bar
- Configurable opacity
- Haptic feedback indicator (shake, ripple ring, motor bars)
- Themes: **Xbox** / **PlayStation** / **Switch**

### 📌 Sidebar
Controls are sent from Chrome's built-in side panel — no visual element is injected into the page. Ideal for a clean, full-screen game view.

### ⌨️ KB + Mouse
Maps keyboard keys and mouse buttons to gamepad inputs, and converts mouse movement into right-stick (RS) analog values.

**Default bindings (Fortnite Combat Pro layout):**

| Key | Button | Key | Button |
|---|---|---|---|
| `Space` | A — Jump | `Mouse Left` | RT — Fire |
| `Q` | B — Build | `Mouse Right` | LT — ADS |
| `R` | X — Reload | `Mouse Middle` | R3 — Melee |
| `F` | Y — Pickaxe | `Tab` | Select |
| `Ctrl` | LB — Crouch | `M` | Start |
| `G` | RB — Edit | `Shift` | L3 — Sprint |
| `Z/X/C/V` | D-pad ↑←↓→ | `B` | Home |
| `WASD` | Left stick (fixed) | Mouse Δ | Right stick (fixed) |
| `Esc` | Exit KB+Mouse mode | `` ` `` | Toggle HUD |

All bindings are remappable. Each row has **SET** / **✕ Clear** / **↺ Reset** controls.

---

## ⚙️ Settings Reference

### Toggle Hotkey
Default: `Alt+Shift+G`. Fires while the game page is focused. Also configurable at `chrome://extensions/shortcuts`.

### Gamepad Slot
Selects which of the four gamepad slots (1–4) the virtual controller occupies. Useful when a real controller is already connected and the game expects a second player.

### Controller Themes *(Visual mode only)*

| Theme | A | B | X | Y |
|---|---|---|---|---|
| **Xbox** (default) | A 🟢 | B 🔴 | X 🔵 | Y 🟡 |
| **PlayStation** | Cross | Circle | Square | Triangle |
| **Switch** | B 🔴 | A 🟢 | Y 🟡 | X 🔵 |

> Only labels and colours change — layout, button indices, and event handlers are identical across themes.

### Haptic Feedback *(Visual mode only)*
When a game calls `vibrationActuator.playEffect()`, the overlay reacts visually:
- Motor bars coloured by intensity (cyan → orange → red)
- Panel shake proportional to magnitude
- Ripple ring and border glow

Can be toggled off in the side panel.

### RS Sensitivity Curve *(KB+Mouse only)*

| Preset | Shape | Best for |
|---|---|---|
| **Linear** | 1:1 straight | Predictable, consistent |
| **Expo** | Slow → fast | High-precision aiming |
| **S-Curve** | Smooth at ends, fast in the middle | Balanced feel |
| **Custom** | Drag control points, right-click to remove | Full control |

### Mouse → Joystick Settings *(KB+Mouse only)*

| Setting | Default | Range | Description |
|---|---|---|---|
| Sensitivity | `10` | `2–40` | px/frame needed for full stick deflection (lower = more sensitive) |
| Response | `0.75` | `0.05–1.0` | Lerp factor while mouse is moving |
| Momentum | `0.85` | `0.50–0.99` | Decay factor after mouse stops |
| Dead Zone | `0.03` | `0.00–0.20` | Snap-to-zero threshold |
| Circular Clamp | `On` | toggle | Limits stick to unit circle, matching real hardware behaviour |

A live **dead-zone visualiser** (two canvas circles for LS / RS) shows the current stick position relative to the dead-zone ring.

### Preset Profiles *(KB+Mouse only)*
Named snapshots of bindings + mouse settings + sensitivity curve.

- Click a profile to **apply it immediately**.
- Changes to bindings / mouse settings / curve are **auto-saved** to the active profile (Default is read-only).
- **+ Add New** — snapshot current settings as a new profile.
- **Delete** — remove any non-default profile.
- **Cycle hotkey** — jump to the next profile in the list without opening the side panel.

### Macros *(KB+Mouse only)*
Compose a sequence of controller inputs and replay them with a single key press.

**Step fields:**
- **Action** — Button, Trigger (with force 0–1), or Axis (with value −1 to +1)
- **Hold** — Duration the input is held (ms)
- **Gap after** — Wait before the next step (ms)
- **∥ Parallel** — Execute at the same time as the previous step (for chord inputs)

**Per-macro hotkey** — fires while the game page is focused, not just the side panel.

---

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────┐
│                     Chrome Side Panel                   │
│  sidepanel.html + sidepanel.js                          │
│  (UI, settings, mode selector, macros, profiles)        │
└──────────────────┬──────────────────────────────────────┘
                   │ chrome.runtime messages
┌──────────────────▼──────────────────────────────────────┐
│             background.js  (Service Worker)             │
│  Tab state tracking, hotkey relay, SW-restart recovery  │
└──────┬──────────────────────────────────┬───────────────┘
       │ chrome.tabs.sendMessage          │ chrome.runtime.sendMessage
┌──────▼──────────────────────────────┐   │
│  content_start.js  (document_start) │   │
│  Injects injected.js into MAIN world│   │
└──────┬──────────────────────────────┘   │
       │ <script src> tag injection       │
┌──────▼──────────────────────────────┐   │
│  injected.js  (MAIN world)          │   │
│  Patches navigator.getGamepads()    │   │
│  Manages virtual gamepad state      │   │
└──────┬──────────────────────────────┘   │
       │ window.postMessage ◄─────────────┘
┌──────▼──────────────────────────────────────────────────┐
│  content.js  (ISOLATED world, document_idle)            │
│  Bridges runtime messages ↔ postMessage                 │
│  Handles in-page hotkeys, macros, profile cycling       │
└──────┬──────────────────────────────────────────────────┘
       │ window.postMessage
       ├──► overlay.js      (Shadow DOM floating controller)
       └──► mouse_mode.js   (KB+Mouse HUD + input loop)
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for a detailed walkthrough.

---

## 📁 File Structure

```
virtual-gamepad/
│
├── manifest.json          # MV3 manifest — permissions, scripts, commands
│
├── background.js          # Service Worker: tab state, hotkey relay,
│                          #   SW-restart persistence via chrome.storage
│
├── content_start.js       # Runs at document_start (ISOLATED world)
│                          #   Injects injected.js into the page MAIN world
│
├── content.js             # Runs at document_idle (ISOLATED world)
│                          #   Message bridge: runtime ↔ postMessage
│                          #   In-page hotkeys, macro playback, profile cycling
│
├── injected.js            # Runs in MAIN world (injected via <script> tag)
│                          #   Monkey-patches navigator.getGamepads()
│                          #   Manages virtual Gamepad object state
│
├── overlay.js             # Visual overlay controller (Shadow DOM)
│                          #   Draggable floating gamepad, themes, haptics
│
├── mouse_mode.js          # KB+Mouse mode
│                          #   Key bindings, mouse→RS conversion, HUD,
│                          #   dead-zone visualiser, sensitivity curve
│
├── sidepanel.html         # Side panel markup
├── sidepanel.js           # Side panel logic — all UI interactions,
│                          #   settings persistence, profiles, macros,
│                          #   curve editor
│
├── icons/
│   └── icon128.png        # Extension icon
│
├── 
│   ├── ARCHITECTURE.md    # Deep-dive: message flow and state model
│   ├── MESSAGE_API.md     # Full reference of all inter-script messages
│
└── CHANGELOG.md           # Version history
```

---

## 🔄 State Sync Model

The extension stays consistent across several failure scenarios:

| Scenario | Behaviour |
|---|---|
| **Panel re-opened** | Mode, injection status, and all settings restored immediately |
| **Service Worker restart** | `preferredMode` persisted to `chrome.storage.local`; hotkey always uses the correct mode |
| **Page reload / navigation** | Injection resets automatically; a warning is shown in the panel |
| **Hotkey toggle** | Panel status indicator and in-page overlay stay in sync regardless of which fired first |
| **Concurrent real controller** | Virtual gamepad occupies a configurable slot; real pads fill the remaining slots |

---

## 🧪 Tested On

- [gamepad-tester.com](https://gamepad-tester.com)
- [html5gamepad.com](https://html5gamepad.com)
- [xbox.com/play](https://xbox.com/play) (xCloud — strict CSP)
- Various itch.io browser games

---

## 📖 Documentation

| Document | Description |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Message flow, world boundaries, state model |
| [`MESSAGE_API.md`](MESSAGE_API.md) | Complete reference of all inter-script messages |
| [`CHANGELOG.md`](CHANGELOG.md) | Version history |

---

## 📜 License

MIT — see [LICENSE](LICENSE) for details.
