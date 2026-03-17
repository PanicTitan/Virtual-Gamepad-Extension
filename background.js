/**
 * background.js — Service Worker 
 *
 * @module background
 */

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

/** @type {Object<number, { injected:boolean, mode:string, everConnected:boolean }>} */
const tabState = {};

/**
 * Debounce map: tabId → timestamp of last HOTKEY_TOGGLE from content.
 * Prevents double-fire when both chrome.commands AND content.js keydown
 * handle the same keypress (both Alt+Shift+G by default).
 * If content already sent HOTKEY_TOGGLE within 400ms, chrome.commands skips.
 * @type {Map<number, number>}
 */
const recentHotkeyToggle = new Map();

/**
 * Return the live state for a tab, defaulting to safe values.
 * @param {number} tabId
 * @returns {{ injected:boolean, mode:string, everConnected:boolean }}
 */
function getState(tabId) {
    return tabState[tabId] || { injected: false, mode: 'overlay', everConnected: false };
}

/**
 * Send a message to the content script in a tab, silently ignoring errors.
 * @param {number} tabId
 * @param {object} message
 */
function relayToTab(tabId, message) {
    chrome.tabs.sendMessage(tabId, message, () => void chrome.runtime.lastError);
}

/**
 * Broadcast to all extension pages (side panel). Errors are swallowed.
 * @param {object} message
 */
function broadcast(message) {
    chrome.runtime.sendMessage(message).catch(() => { });
}

// -- Toggle inject -------------------------------------------------------------
/**
 * Toggle the virtual gamepad on/off for a tab.
 * tabState[tabId] must be up-to-date BEFORE calling this function.
 * @param {number} tabId
 */
function toggleTab(tabId) {
    const state = getState(tabId);

    if (!state.injected) {
        // If tabState has the default mode, check storage for a persisted preference
        if (!state.mode || state.mode === 'overlay') {
            chrome.storage.local.get('preferredMode', (res) => {
                const mode = res.preferredMode || 'overlay';
                tabState[tabId] = { ...state, injected: true, mode };
                relayToTab(tabId, { from: 'sidepanel', action: 'INJECT', mode });
                broadcast({ from: 'background', action: 'HOTKEY_INJECT', data: { mode } });
                if (mode === 'sidebar') chrome.sidePanel.open({ tabId }).catch(() => { });
            });
        } else {
            tabState[tabId] = { ...state, injected: true };
            relayToTab(tabId, { from: 'sidepanel', action: 'INJECT', mode: state.mode });
            broadcast({ from: 'background', action: 'HOTKEY_INJECT', data: { mode: state.mode } });
            if (state.mode === 'sidebar') chrome.sidePanel.open({ tabId }).catch(() => { });
        }
    } else {
        tabState[tabId] = { ...state, injected: false };
        relayToTab(tabId, { from: 'sidepanel', action: 'REMOVE' });
        broadcast({ from: 'background', action: 'HOTKEY_REMOVE', data: {} });
    }
}

// -- Chrome named command (Alt+Shift+G default) --------------------------------
chrome.commands.onCommand.addListener((command) => {
    if (command !== 'toggle-gamepad') return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tabId = tabs[0]?.id; if (!tabId) return;

        // If content.js already sent HOTKEY_TOGGLE for this keypress (within 400 ms),
        // skip — otherwise we'd double-toggle (enable then immediately re-enable).
        const last = recentHotkeyToggle.get(tabId) || 0;
        if (Date.now() - last < 400) return;

        // Query content for live injection state before toggling, so this path also
        // works correctly after a SW restart that wiped tabState.
        chrome.tabs.sendMessage(
            tabId,
            { from: 'sidepanel', action: 'GET_CONTENT_STATE' },
            (cs) => {
                void chrome.runtime.lastError;
                if (cs) {
                    tabState[tabId] = {
                        ...getState(tabId),
                        injected: !!cs.gamepadActive,
                        mode: cs.mode || getState(tabId).mode,
                    };
                }
                toggleTab(tabId);
            }
        );
    });
});

// -- Central message listener --------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

    // -- Side panel messages -------------------------------------------------
    if (message.from === 'sidepanel') {

        // GET_STATE: panel opened — ping the content script for live state first,
        // then merge with in-memory tabState and stored preferredMode.
        // This ensures accurate results even after a SW restart wipes tabState.
        if (message.action === 'GET_STATE') {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                const tabId = tabs[0]?.id;
                if (!tabId) { sendResponse({}); return; }
                const live = getState(tabId);

                chrome.storage.local.get('preferredMode', (res) => {
                    const storedMode = res.preferredMode || 'overlay';
                    // Use in-memory mode if it was explicitly set; fall back to storage
                    const memMode = (live.mode && live.mode !== 'overlay') ? live.mode : storedMode;

                    // Directly ping the content script for its live state.
                    // Content scripts persist with the page (unlike the SW), so this
                    // works even after a SW restart clears tabState.
                    chrome.tabs.sendMessage(
                        tabId,
                        { from: 'sidepanel', action: 'GET_CONTENT_STATE' },
                        (contentState) => {
                            void chrome.runtime.lastError; // suppress "no receiver" errors on restricted pages

                            if (contentState) {
                                // Content responded — use its authoritative live state
                                const liveMode = contentState.mode || memMode;
                                const liveActive = !!contentState.gamepadActive;
                                tabState[tabId] = {
                                    ...live,
                                    injected: liveActive,
                                    everConnected: live.everConnected || liveActive,
                                    mode: liveActive ? liveMode : (live.mode || storedMode),
                                };
                            }
                            // Return the freshest state we now have
                            const final = getState(tabId);
                            const finalMode = (final.mode && final.mode !== 'overlay') ? final.mode : storedMode;
                            sendResponse({ tabId, state: { ...final, mode: finalMode } });
                        }
                    );
                });
            });
            return true; // async
        }

        // SET_PREFERRED_MODE: user clicked a mode card — persist immediately
        if (message.action === 'SET_PREFERRED_MODE') {
            chrome.storage.local.set({ preferredMode: message.mode });
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                const tabId = tabs[0]?.id;
                if (tabId) tabState[tabId] = { ...getState(tabId), mode: message.mode };
            });
            sendResponse({ status: 'ok' });
            return true;
        }

        // All other side-panel messages → relay to content script in active tab
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tabId = tabs[0]?.id; if (!tabId) return;
            if (message.action === 'INJECT') tabState[tabId] = { ...getState(tabId), injected: true, mode: message.mode || 'overlay' };
            else if (message.action === 'REMOVE') tabState[tabId] = { ...getState(tabId), injected: false };
            else if (message.action === 'SET_MODE') tabState[tabId] = { ...getState(tabId), mode: message.mode };
            relayToTab(tabId, message);
        });
        sendResponse({ status: 'relayed' });
        return true;
    }

    // -- Content script messages ---------------------------------------------
    if (message.from === 'content') {

        // HOTKEY_TOGGLE: content sends its live state so SW-restarted tabState is
        // corrected BEFORE toggleTab makes an inject-vs-remove decision.
        if (message.action === 'HOTKEY_TOGGLE') {
            const tabId = sender.tab?.id;
            if (tabId) {
                // Record timestamp so chrome.commands debounce knows content already handled this key
                recentHotkeyToggle.set(tabId, Date.now());
                setTimeout(() => recentHotkeyToggle.delete(tabId), 500);

                // Update tabState from the content-reported live state (survives SW restart)
                if (message.data) {
                    tabState[tabId] = {
                        ...getState(tabId),
                        injected: !!message.data.gamepadActive,
                        mode: message.data.currentMode || getState(tabId).mode,
                    };
                }
                toggleTab(tabId);
            }
            sendResponse({ status: 'ok' });
            return;
        }

        // MODE_CHANGED: content switched modes — keep tabState in sync in real-time
        if (message.action === 'MODE_CHANGED') {
            const tabId = sender.tab?.id;
            if (tabId && message.data?.mode) {
                tabState[tabId] = { ...getState(tabId), mode: message.data.mode };
            }
            sendResponse({ status: 'ok' });
            return;
        }

        // PROFILE_CYCLED: content script cycled profile via in-page hotkey — notify panel
        if (message.action === 'PROFILE_CYCLED') {
            broadcast({ from: 'background', action: 'PROFILE_CYCLED', data: message.data });
            sendResponse({ status: 'ok' });
            return;
        }

        if (message.action === 'STATUS') {
            const tabId = sender.tab?.id;
            if (tabId) {
                const ev = message.data?.event;
                if (ev === 'connected') tabState[tabId] = { ...getState(tabId), injected: true, everConnected: true };
                else if (ev === 'disconnected') tabState[tabId] = { ...getState(tabId), injected: false };
            }
        }

        broadcast({ from: 'background', action: message.action, data: message.data });
        sendResponse({ status: 'ok' });
    }
});

// -- Tab lifecycle -------------------------------------------------------------
chrome.tabs.onActivated.addListener(({ tabId }) => {
    broadcast({ from: 'background', action: 'TAB_CHANGED', data: { tabId } });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading') {
        if (tabState[tabId]) tabState[tabId] = { ...tabState[tabId], injected: false, everConnected: false };
        broadcast({ from: 'background', action: 'TAB_NAVIGATED', data: { tabId } });
    }
});

chrome.tabs.onRemoved.addListener((tabId) => { delete tabState[tabId]; });
