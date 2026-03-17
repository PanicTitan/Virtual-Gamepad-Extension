/**
 * content_start.js — Runs at document_start, BEFORE any page scripts.
 *
 * Immediately injects injected.js into the page's MAIN world via a
 * <script src> tag so that navigator.getGamepads() is patched before the
 * game engine (xCloud, Phaser, Unity WebGL, etc.) can cache the native
 * function reference.
 *
 * Why <script src> instead of chrome.scripting.executeScript?
 *   Pages like xCloud enforce strict Content-Security-Policy headers that
 *   block inline script execution. Extension resource URLs
 *   (chrome-extension://) are always exempt from page CSP.
 *
 * The virtual gamepad starts INACTIVE — it only adds itself to getGamepads()
 * and fires gamepadconnected once the user clicks "Inject" in the side panel.
 *
 * @module content_start
 */
(function () {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('injected.js');
    script.onload = () => script.remove();
    // document.documentElement is always available at document_start
    document.documentElement.prepend(script);
})();
