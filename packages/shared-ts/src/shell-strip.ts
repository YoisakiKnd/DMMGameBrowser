/**
 * Generates clean, cross-platform CSS & JS to strip away DMM/FANZA's noisy
 * header, sidebars, footers, and ad frames, leaving only the centered game frame.
 * Works inside desktop CEF Alloy, iOS WKWebView, and Android GeckoView.
 */
export function buildDmmShellStripCss(extraCss = ""): string {
  return `
/* DMMGameBrowser: minimal game-only viewport */
html, body {
  margin: 0 !important;
  padding: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  overflow: hidden !important;
  background: #0b0c10 !important;
}

/* Hide DMM/FANZA chrome, navbars, banners, recommendation rails, and footers */
header, footer, nav,
#dmm-ntgnavi-renew,
#ntg-recommend,
.dmm-ntgnavi,
.ntg-header,
.ntg-footer,
.area-naviapp,
.area-pickupgame,
.area-recommend,
[class*="banner"],
[id*="banner"],
[class*="ad-"],
[id*="ad-"] {
  display: none !important;
  visibility: hidden !important;
  height: 0 !important;
  overflow: hidden !important;
}

/* Center and maximize the actual game iframe container */
#area-game,
#game_frame,
iframe#game_frame,
iframe[src*="osapi.dmm.com"],
iframe[name="game_frame"] {
  position: fixed !important;
  inset: 0 !important;
  margin: auto !important;
  border: 0 !important;
  z-index: 2147483647 !important;
  background: #000 !important;
}
${extraCss}
`.trim();
}

export function buildDmmShellStripJs(): string {
  return `
(() => {
  if (window.__DGB_SHELL_STRIPPED__) return;
  window.__DGB_SHELL_STRIPPED__ = true;

  const fitGameFrame = () => {
    const frame =
      document.querySelector('iframe#game_frame') ||
      document.querySelector('iframe[src*="osapi.dmm.com"]') ||
      document.querySelector('iframe[name="game_frame"]');
    if (!frame) return;

    const nativeW = Number(frame.getAttribute('width')) || frame.clientWidth || 1280;
    const nativeH = Number(frame.getAttribute('height')) || frame.clientHeight || 720;
    const scale = Math.min(window.innerWidth / nativeW, window.innerHeight / nativeH);

    frame.style.width = nativeW + 'px';
    frame.style.height = nativeH + 'px';
    frame.style.transformOrigin = 'center center';
    frame.style.transform = 'scale(' + scale.toFixed(4) + ')';
  };

  window.addEventListener('resize', fitGameFrame, { passive: true });
  const observer = new MutationObserver(fitGameFrame);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  fitGameFrame();
})();
`.trim();
}
