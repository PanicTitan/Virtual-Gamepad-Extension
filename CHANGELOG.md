# Changelog

All notable changes to the **Virtual Gamepad** extension will be documented in this file.

## [17.0.0] - Current Release
### Added
- **Macro System**: Record multi-step input sequences (button presses, trigger pulls, axis movements) with custom delays and parallel execution, triggerable via dedicated hotkeys.
- **Preset Profiles**: Save named snapshots of key bindings, mouse settings, and sensitivity curves. Includes a dedicated hotkey to cycle profiles while in-game without opening the side panel.
- **Sidebar Mode**: A brand-new mode allowing gamepad control entirely from Chrome's side panel, leaving a zero-footprint UI on the game page.
- **Dynamic Hotkeys**: `Alt+Shift+G` (default) inject/remove toggle now works seamlessly whether the game page or the Chrome UI is focused.

### Changed
- Complete overhaul of the side panel UI with categorized sections, collapsible menus, and dynamic syncing.
- All user preferences (slot, themes, haptics, opacity, curves, bindings) are now proactively persisted to `chrome.storage.local` to survive browser restarts and page reloads.

## [16.0.0] - Service Worker & State Sync Overhaul
### Changed
- **Resilient State Sync**: Completely overhauled the state sync model to handle Manifest V3 Service Worker lifecycle terminations (which wipe in-memory state after ~30s of inactivity).
- **Authoritative Content State**: `GET_STATE` calls now directly ping the content script (`GET_CONTENT_STATE`) to merge live in-page state with background memory, ensuring the side panel always displays accurate injection status.
- **Smart Hotkey Toggling**: `HOTKEY_TOGGLE` events now bundle `gamepadActive` and `currentMode` directly from `content.js`. This guarantees accurate inject/remove toggle decisions even if the background worker was asleep.
- **Real-time Mode Tracking**: `setCurrentMode()` now emits `MODE_CHANGED` to keep the background `tabState` perfectly synchronized with the active UI layer.

## [12.0.0] - Haptics & Mouse Curve Update
### Added
- **Haptic Feedback (Visual Overlay)**: The overlay now reacts to `vibrationActuator.playEffect()` calls from the game engine. Features include dynamic panel shake, a ripple ring, motor bar intensity coloring, and a brief border flash proportional to strong/weak magnitudes.
- **Piecewise Sensitivity Curves (KB+Mouse)**: Replaced static presets with a dynamic control-point array. The array is interpolated per frame using a monotone cubic (Hermite) spline to provide smooth, overshoot-free aiming.
- **Dead-Zone Visualizer (KB+Mouse)**: Added two live 52x52 canvas circles (LS / RS) to the HUD, visually demonstrating live stick position against the dead-zone snap ring.
- **HUD High/Low Tips**: The KB+Mouse HUD now explicitly displays the effective minimum (dead-zone snap) and maximum (post-curve output) values to help users tune settings.

### Fixed
- **Trigger Pointer Isolation**: Fixed a bug introduced in v11 where capture-phase `absorbPointer` was killing `setupTrigger` events. `stopPropagation` is now safely isolated inside the trigger's own handlers, allowing LT/RT drags to function properly without bubbling to the game canvas.

## [11.0.0] - Dynamic Slots & Haptic Intercepts
### Added
- **Gamepad Slots (`VGPAD_SET_SLOT`)**: Added the ability to dynamically change the virtual controller's slot index (Player 1–4) at runtime without requiring a page refresh. Real controllers automatically fill the remaining slots.
- **Haptic Proxy API**: Added a proxy for `vibrationActuator` inside the `injected.js` script. It safely intercepts haptic calls (preventing engine crashes on missing actuators) and forwards them to the UI via `VGPAD_HAPTIC` messages.
