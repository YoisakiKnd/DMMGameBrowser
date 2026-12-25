#include "dgb_client.hpp"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#if defined(OS_WIN)
#include <windows.h>
#endif

#include "cookie_io.hpp"
#include "window_ops.hpp"
#include "include/cef_app.h"
#include "include/wrapper/cef_helpers.h"

namespace dgb::cef {

namespace {

namespace fs = std::filesystem;

constexpr const char* kDmmOuterStripScript = R"JS(
(() => {
  if (window.__DGB_OUTER_STRIP_INIT__) {
    if (typeof window.__DGB_APPLY_STRIP__ === 'function') window.__DGB_APPLY_STRIP__();
    return;
  }
  window.__DGB_OUTER_STRIP_INIT__ = true;
  window.__DGB_STRIP_ENABLED__ = true;
  window.__DGB_FIT_MODE__ = 'contain';

  const host = (location.hostname || '').toLowerCase();
  if (!host.endsWith('dmm.co.jp') && !host.endsWith('dmm.com')) return;

  const STYLE_ID = '__dgb_outer_strip_css__';
  let applying = false;
  let verifiedOuterGameFrame = null;

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      html.dgb-immersive,
      html.dgb-immersive body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: 100vw !important;
        max-height: 100vh !important;
        overflow: hidden !important;
        background: #000000 !important;
      }
      html.dgb-immersive [data-dgb-hide="1"] {
        display: none !important;
        visibility: hidden !important;
        height: 0 !important;
        max-height: 0 !important;
      }
      html.dgb-immersive [data-dgb-keep="1"] {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: 100% !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: none !important;
        max-height: none !important;
        background: #000000 !important;
        border: 0 !important;
        overflow: hidden !important;
        transform: none !important;
      }
      html.dgb-immersive iframe[data-dgb-game-frame="1"] {
        position: fixed !important;
        left: 0 !important;
        top: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: none !important;
        max-height: none !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: #000000 !important;
        z-index: 2147483640 !important;
        transform: none !important;
        display: block !important;
        visibility: visible !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  };

  const findGameFrame = () => {
    if (verifiedOuterGameFrame && verifiedOuterGameFrame.isConnected) {
      return verifiedOuterGameFrame;
    }
    const direct =
      document.querySelector('iframe#game_frame') ||
      document.querySelector('iframe[name="game_frame"]') ||
      document.querySelector('iframe[src*="osapi.dmm"]');
    if (direct) return direct;

    const p = location.pathname || '';
    if (!p.includes('/play/') && !p.includes('/game/') && !p.includes('/gadgets/')) {
      return null;
    }
    let best = null;
    let bestTop = Infinity;
    for (const f of document.querySelectorAll('iframe')) {
      const rect = f.getBoundingClientRect();
      const w = Number(f.getAttribute('width')) || rect.width || f.clientWidth || 0;
      const h = Number(f.getAttribute('height')) || rect.height || f.clientHeight || 0;
      if (w >= 480 && h >= 280 && rect.top < 350) {
        if (!best || rect.top + 80 < bestTop) {
          best = f;
          bestTop = rect.top;
        }
      }
    }
    return best;
  };

  const clearMarkers = () => {
    document.documentElement.classList.remove('dgb-immersive');
    document.querySelectorAll('[data-dgb-hide]').forEach((el) => el.removeAttribute('data-dgb-hide'));
    document.querySelectorAll('[data-dgb-keep]').forEach((el) => el.removeAttribute('data-dgb-keep'));
    document.querySelectorAll('[data-dgb-game-frame]').forEach((el) => {
      el.removeAttribute('data-dgb-game-frame');
      el.style.width = '';
      el.style.height = '';
      el.style.transform = '';
    });
  };

  const applyStrip = () => {
    if (applying) return;
    applying = true;
    try {
      if (!window.__DGB_STRIP_ENABLED__) {
        clearMarkers();
        return;
      }
      const frame = findGameFrame();
      if (!frame || !document.body) return;

      ensureStyle();
      document.documentElement.classList.add('dgb-immersive');
      document.querySelectorAll('[data-dgb-game-frame]').forEach((el) => {
        if (el !== frame) el.removeAttribute('data-dgb-game-frame');
      });
      document.querySelectorAll('[data-dgb-hide]').forEach((el) => el.removeAttribute('data-dgb-hide'));
      document.querySelectorAll('[data-dgb-keep]').forEach((el) => el.removeAttribute('data-dgb-keep'));
      frame.setAttribute('data-dgb-game-frame', '1');
      frame.setAttribute('scrolling', 'no');
      frame.style.setProperty('width', '100vw', 'important');
      frame.style.setProperty('height', '100vh', 'important');
      frame.style.setProperty('transform', 'none', 'important');

      let cur = frame;
      while (cur && cur !== document.body && cur.parentElement) {
        const parent = cur.parentElement;
        if (parent !== document.body) {
          parent.setAttribute('data-dgb-keep', '1');
        }
        for (const sibling of parent.children) {
          if (sibling !== cur && sibling.id !== '__dgb_osd_toast__') {
            sibling.setAttribute('data-dgb-hide', '1');
          }
        }
        cur = parent;
      }
    } finally {
      applying = false;
    }
  };

  window.addEventListener('message', (ev) => {
    if (!ev || !ev.data || ev.data.__dgb_has_game_canvas__ !== true) return;
    for (const f of document.querySelectorAll('iframe')) {
      try {
        if (f.contentWindow === ev.source) {
          if (verifiedOuterGameFrame !== f) {
            verifiedOuterGameFrame = f;
            applyStrip();
          }
          break;
        }
      } catch {}
    }
  });

  window.__DGB_APPLY_STRIP__ = applyStrip;
  window.__DGB_SET_STRIP__ = (enabled) => {
    window.__DGB_STRIP_ENABLED__ = !!enabled;
    applyStrip();
  };
  window.__DGB_SET_FIT_MODE__ = (mode) => {
    window.__DGB_FIT_MODE__ = mode === 'fill' ? 'fill' : 'contain';
    applyStrip();
  };

  const runOuter = () => {
    applyStrip();
    setTimeout(applyStrip, 350);
    setTimeout(applyStrip, 1200);
  };
  window.addEventListener('resize', applyStrip, { passive: true });
  new MutationObserver(applyStrip).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runOuter, { once: true });
  } else {
    runOuter();
  }
})();
)JS";

// Universal sub-frame game isolator injected into EVERY http/https sub-frame
// (osapi.dmm.com, osapi.dmm.co.jp, cloudfront.net, kcs2, Unity WebGL, PixiJS, etc.).
// - If the sub-frame wraps another game <iframe>: strips all sibling bars/banners and stretches the iframe to 100vw x 100vh.
// - If the sub-frame hosts the game <canvas>: strips ALL promo banners/footers/Discord links/scrollbars and fits the <canvas> cleanly into 100vw x 100vh!
constexpr const char* kUniversalSubFrameGameScript = R"JS(
(() => {
  if (window.__DGB_SUBFRAME_INIT__) {
    if (typeof window.__DGB_SUBFRAME_APPLY__ === 'function') window.__DGB_SUBFRAME_APPLY__();
    return;
  }
  window.__DGB_SUBFRAME_INIT__ = true;
  window.__DGB_STRIP_ENABLED__ = true;
  window.__DGB_FIT_MODE__ = 'contain';

  const STYLE_ID = '__dgb_subframe_clean_css__';
  const BANNER_RE = /banner|promo|ad[-_]|ads|footer|header|notice|news|oshirase|announce|info[-_]?bar|information|campaign|discord|fanza|sns|share|recommend|spacing_top|dmm[-_]?ntg/i;
  const NOTICE_IFRAME_RE = /notice|news|oshirase|announce|information|\/info[\/._-]|info\.html|maintenance|campaign|banner|twitter|x\.com|discord|faq|help|support|ranking|doubleclick|googlesyndication|facebook|ad[-_]|webview|kiyaku|terms/i;
  const OVERLAY_RE = /loading|progress|spinner|modal|dialog|ime|input|toast|overlay|splash/i;
  const HOST = (location.hostname || '').toLowerCase();
  const IS_DMM_WRAPPER_HOST =
    HOST.includes('osapi.dmm.') ||
    HOST.endsWith('.dmm.com') ||
    HOST.endsWith('.dmm.co.jp');

  let applying = false;
  let naturalAspect = 0;
  let reportedKey = '';
  let observedEl = null;
  let verifiedGameIframe = null;

  const notifyParentHasGame = () => {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ __dgb_has_game_canvas__: true }, '*');
      }
    } catch {}
  };

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      html.dgb-sub-clean,
      html.dgb-sub-clean body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: 100vw !important;
        max-height: 100vh !important;
        overflow: hidden !important;
        background: #000000 !important;
      }
      html.dgb-sub-clean [data-dgb-sub-hide="1"] {
        display: none !important;
        visibility: hidden !important;
        height: 0 !important;
        max-height: 0 !important;
        overflow: hidden !important;
      }
      html.dgb-sub-clean [data-dgb-sub-soft-hide="1"] {
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
      html.dgb-sub-clean [data-dgb-sub-keep="1"] {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: 100% !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: none !important;
        max-height: none !important;
        background: #000000 !important;
        border: 0 !important;
        overflow: hidden !important;
        position: static !important;
        transform: none !important;
        filter: none !important;
        contain: none !important;
      }
      html.dgb-sub-clean iframe[data-dgb-sub-iframe="1"] {
        position: fixed !important;
        left: 0 !important;
        top: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        min-width: 0 !important;
        min-height: 0 !important;
        max-width: none !important;
        max-height: none !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: #000000 !important;
        z-index: 2147483640 !important;
        display: block !important;
        transform: none !important;
      }
      html.dgb-sub-clean canvas[data-dgb-sub-canvas="1"] {
        display: block !important;
        visibility: visible !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        max-width: none !important;
        max-height: none !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  };

  const findNestedGameIframe = () => {
    // Highest certainty: a child frame that explicitly reported hosting a real game <canvas>!
    if (verifiedGameIframe && verifiedGameIframe.isConnected) {
      return verifiedGameIframe;
    }

    // If this document already hosts a game canvas or Unity/Pixi loader container,
    // any sibling <iframe> in the same document is an announcement board / news widget, NEVER the game!
    if (
      document.querySelector(
        'canvas#unity-canvas, #unity-container, #gameContainer, #r_canvas, canvas, script[src*="Unity"], script[src*="loader.js"]'
      )
    ) {
      return null;
    }

    const specific =
      document.querySelector('iframe[src*="kcs2"]') ||
      document.querySelector('#htmlWrap iframe') ||
      document.querySelector('iframe#htmlWrap') ||
      document.querySelector('#flashWrap iframe') ||
      document.querySelector('iframe#game_frame') ||
      document.querySelector('iframe[name="game_frame"]');
    if (specific) return specific;

    // Only unwrap generic nested iframes on DMM/osapi wrapper hosts (Layer 2).
    // Game-origin pages (Layer 3, e.g. cloudfront.net) host <canvas> directly; any iframe there is a notice/info box.
    if (!IS_DMM_WRAPPER_HOST) return null;

    // Wait until DOM is parsed before heuristically unwrapping generic iframes
    // so partially-parsed pages never lock onto a notice box before the game iframe exists.
    if (document.readyState === 'loading') return null;

    let best = null;
    let bestTop = Infinity;
    for (const f of document.querySelectorAll('iframe')) {
      const meta = `${f.getAttribute('src') || ''} ${f.id || ''} ${f.name || ''} ${typeof f.className === 'string' ? f.className : ''}`;
      if (NOTICE_IFRAME_RE.test(meta)) continue;
      const rect = f.getBoundingClientRect();
      const w = Number(f.getAttribute('width')) || rect.width || f.clientWidth || 0;
      const h = Number(f.getAttribute('height')) || rect.height || f.clientHeight || 0;
      // On DMM/osapi pages, the real game iframe ALWAYS sits near the top (rect.top < 350)
      // and appears FIRST in DOM order. Announcement/oshirase/Twitter boxes sit BELOW the game
      // (often taller, e.g. 1280x950 vs 1280x720) and must NEVER beat an earlier/topmost iframe!
      if (w >= 480 && h >= 280 && rect.top < 350) {
        if (!best || rect.top + 80 < bestTop) {
          best = f;
          bestTop = rect.top;
        }
      }
    }
    return best;
  };

  const findGameCanvas = () => {
    const isReadyCanvas = (c) => {
      if (!c) return false;
      const rect = c.getBoundingClientRect();
      const w = Math.max(c.width || 0, rect.width || 0, c.clientWidth || 0);
      const h = Math.max(c.height || 0, rect.height || 0, c.clientHeight || 0);
      // Never hijack an uninitialized 0x0 or default 300x150 canvas before Unity/Pixi boots!
      return w >= 320 && h >= 200;
    };

    const preferred =
      document.querySelector('canvas#unity-canvas') ||
      document.querySelector('#unity-container canvas') ||
      document.querySelector('#gameContainer canvas') ||
      document.querySelector('#r_canvas canvas');
    if (isReadyCanvas(preferred)) return preferred;

    let best = null;
    let bestArea = 0;
    for (const c of document.querySelectorAll('canvas')) {
      const rect = c.getBoundingClientRect();
      const w = Math.max(c.width || 0, rect.width || 0, c.clientWidth || 0);
      const h = Math.max(c.height || 0, rect.height || 0, c.clientHeight || 0);
      if (w >= 320 && h >= 200 && w * h > bestArea) {
        best = c;
        bestArea = w * h;
      }
    }
    return best;
  };

  const shouldKeepCanvasSibling = (el, depth) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') return true;
    // Always preserve HTML5 video/audio elements (e.g. Unity VideoPlayer / opening movies / skill cutscenes)!
    if (tag === 'VIDEO' || tag === 'AUDIO') return true;
    if (el.querySelector && el.querySelector('video, audio')) return true;
    const idClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
    if (BANNER_RE.test(idClass)) return false;
    if (depth > 1) return false;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
    if (OVERLAY_RE.test(idClass)) {
      if (!el.querySelector('a[href*="http"], img[src*="banner"]')) {
        return true;
      }
    }
    if (depth === 0) {
      try {
        const pos = getComputedStyle(el).position;
        if (pos === 'absolute' || pos === 'fixed') {
          // Keep genuine HUD/loading overlays inside the canvas container, hide external links/banners
          if (!el.querySelector('a[href*="http"], img[src*="banner"]')) {
            return true;
          }
        }
      } catch {}
    }
    return false;
  };

  const clearClean = () => {
    document.documentElement.classList.remove('dgb-sub-clean');
    document.querySelectorAll('[data-dgb-sub-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-hide'));
    document.querySelectorAll('[data-dgb-sub-soft-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-soft-hide'));
    document.querySelectorAll('[data-dgb-sub-keep]').forEach((el) => el.removeAttribute('data-dgb-sub-keep'));
    document.querySelectorAll('[data-dgb-sub-iframe]').forEach((el) => el.removeAttribute('data-dgb-sub-iframe'));
    document.querySelectorAll('[data-dgb-sub-canvas]').forEach((el) => {
      el.removeAttribute('data-dgb-sub-canvas');
      el.removeAttribute('data-dgb-applied-size');
      // Restore original inline style instead of wiping width/height to '' (which collapses
      // Unity WebGL canvases to 0x0 and breaks glTexStorage2D / framebuffer attachments!).
      const orig = el.getAttribute('data-dgb-orig-style');
      if (orig !== null) {
        el.setAttribute('style', orig);
        el.removeAttribute('data-dgb-orig-style');
      } else {
        el.style.removeProperty('position');
        el.style.removeProperty('left');
        el.style.removeProperty('top');
        el.style.removeProperty('transform');
        el.style.removeProperty('z-index');
      }
    });
  };

  const reportGameSize = (w, h) => {
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw < 480 || rh < 300 || rw > 3840 || rh > 2160) return;
    const key = `${rw}x${rh}`;
    if (key !== reportedKey) {
      reportedKey = key;
      console.info(`[DGB-SIZE] ${key}`);
    }
  };

  let timerId = 0;
  const scheduleApply = () => {
    if (timerId) return;
    // Use setTimeout instead of requestAnimationFrame because Chromium suspends rAF
    // inside hidden/occluded iframes, which would deadlock cross-frame game detection!
    timerId = setTimeout(() => {
      timerId = 0;
      applySubFrame();
    }, 16);
  };

  window.addEventListener('message', (ev) => {
    if (!ev || !ev.data || ev.data.__dgb_has_game_canvas__ !== true) return;
    for (const f of document.querySelectorAll('iframe')) {
      try {
        if (f.contentWindow === ev.source) {
          if (verifiedGameIframe !== f) {
            verifiedGameIframe = f;
            f.setAttribute('data-dgb-verified-game-iframe', '1');
            notifyParentHasGame();
            scheduleApply();
          }
          break;
        }
      } catch {}
    }
  });

  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => scheduleApply())
    : null;

  const applySubFrame = () => {
    if (applying) return;
    applying = true;
    try {
      if (!window.__DGB_STRIP_ENABLED__) {
        clearClean();
        return;
      }
      if (!document.body) return;

      // Immediately tell parent frames if this frame contains a Unity/Pixi game container or canvas,
      // even while the canvas is still initializing, so parent wrappers lock onto THIS iframe!
      if (
        document.querySelector(
          'canvas#unity-canvas, #unity-container, #gameContainer, #r_canvas, canvas'
        )
      ) {
        notifyParentHasGame();
      }

      // Priority 1: Game <canvas> ALWAYS takes precedence over any sibling <iframe>
      // (so Unity/PixiJS games never get overridden by an announcement/notice <iframe> below the canvas!)
      const canvas = findGameCanvas();
      if (canvas) {
        const isAlreadyStyled = canvas.getAttribute('data-dgb-sub-canvas') === '1';
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();

        // Determine true aspect ratio from canvas buffer dimensions (DPR cancels out!) or initial CSS rect
        let bufW = canvas.width || 0;
        let bufH = canvas.height || 0;
        let logicalW = 0;
        let logicalH = 0;

        if (bufW >= 480 && bufH >= 300) {
          naturalAspect = bufW / bufH;
          if (dpr > 1.05 && bufW > 1600) {
            logicalW = Math.round(bufW / dpr);
            logicalH = Math.round(bufH / dpr);
          } else {
            logicalW = bufW;
            logicalH = bufH;
          }
        } else if (!isAlreadyStyled && rect.width >= 480 && rect.height >= 300) {
          naturalAspect = rect.width / rect.height;
          logicalW = Math.round(rect.width);
          logicalH = Math.round(rect.height);
        } else if (!naturalAspect) {
          naturalAspect = 16 / 9;
        }

        if (logicalW >= 480 && logicalH >= 300) {
          reportGameSize(logicalW, logicalH);
        }

        if (canvas !== observedEl) {
          if (observedEl && ro) ro.unobserve(observedEl);
          observedEl = canvas;
          if (ro) ro.observe(canvas);
        }

        ensureStyle();
        document.documentElement.classList.add('dgb-sub-clean');
        // Clear any stale iframe/hide markers from an earlier pass before canvas booted!
        document.querySelectorAll('[data-dgb-sub-iframe]').forEach((el) => el.removeAttribute('data-dgb-sub-iframe'));
        document.querySelectorAll('[data-dgb-sub-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-hide'));
        document.querySelectorAll('[data-dgb-sub-soft-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-soft-hide'));
        document.querySelectorAll('[data-dgb-sub-keep]').forEach((el) => el.removeAttribute('data-dgb-sub-keep'));
        if (!isAlreadyStyled) {
          canvas.setAttribute('data-dgb-orig-style', canvas.getAttribute('style') || '');
        }
        canvas.setAttribute('data-dgb-sub-canvas', '1');
        notifyParentHasGame();

        // Hide all promo banners, announcement iframes, Discord links, FANZA bars, footers & headers
        let cur = canvas;
        let depth = 0;
        while (cur && cur !== document.body && cur.parentElement) {
          const parent = cur.parentElement;
          if (parent !== document.body) {
            parent.setAttribute('data-dgb-sub-keep', '1');
          }
          for (const sibling of parent.children) {
            if (sibling === cur) continue;
            if (!shouldKeepCanvasSibling(sibling, depth)) {
              sibling.setAttribute('data-dgb-sub-hide', '1');
            }
          }
          cur = parent;
          depth++;
        }

        // Fit or Fill the pure game <canvas> inside 100vw x 100vh cleanly (preserves mouse coordinates!)
        // Guard >= 200x150 so zero-sized hidden/background views NEVER collapse Unity's WebGL backbuffer!
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (vw >= 200 && vh >= 150) {
          const mode = window.__DGB_FIT_MODE__ === 'fill' ? 'fill' : 'contain';
          let tw = vw;
          let th = vh;
          if (mode !== 'fill') {
            const ar = naturalAspect > 0.2 ? naturalAspect : (16 / 9);
            if (vw / vh > ar) {
              th = vh;
              tw = Math.round(vh * ar);
            } else {
              tw = vw;
              th = Math.round(vw / ar);
            }
          }
          const sizeKey = `${mode}:${tw}x${th}`;
          if (canvas.getAttribute('data-dgb-applied-size') !== sizeKey) {
            canvas.setAttribute('data-dgb-applied-size', sizeKey);
            if (mode === 'fill') {
              canvas.style.setProperty('position', 'fixed', 'important');
              canvas.style.setProperty('left', '0', 'important');
              canvas.style.setProperty('top', '0', 'important');
              canvas.style.setProperty('transform', 'none', 'important');
              canvas.style.setProperty('width', '100vw', 'important');
              canvas.style.setProperty('height', '100vh', 'important');
              canvas.style.setProperty('z-index', '2147483640', 'important');
            } else {
              canvas.style.setProperty('position', 'fixed', 'important');
              canvas.style.setProperty('left', '50%', 'important');
              canvas.style.setProperty('top', '50%', 'important');
              canvas.style.setProperty('transform', 'translate(-50%, -50%)', 'important');
              canvas.style.setProperty('width', tw + 'px', 'important');
              canvas.style.setProperty('height', th + 'px', 'important');
              canvas.style.setProperty('z-index', '2147483640', 'important');
            }
          }
        }
        return;
      }

      // Priority 2: Only when this frame has NO game <canvas>, unwrap a nested game <iframe>
      // (e.g. osapi.dmm.com wrapping KanColle kcs2 or cloudfront.net)
      const nestedIframe = findNestedGameIframe();
      if (nestedIframe) {
        if (nestedIframe !== observedEl) {
          if (observedEl && ro) ro.unobserve(observedEl);
          observedEl = nestedIframe;
          if (ro) ro.observe(nestedIframe);
        }
        ensureStyle();
        document.documentElement.classList.add('dgb-sub-clean');
        // Clear stale markers in case we switched from a fallback iframe to a verified game iframe!
        document.querySelectorAll('[data-dgb-sub-iframe]').forEach((el) => {
          if (el !== nestedIframe) el.removeAttribute('data-dgb-sub-iframe');
        });
        document.querySelectorAll('[data-dgb-sub-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-hide'));
        document.querySelectorAll('[data-dgb-sub-soft-hide]').forEach((el) => el.removeAttribute('data-dgb-sub-soft-hide'));
        document.querySelectorAll('[data-dgb-sub-keep]').forEach((el) => el.removeAttribute('data-dgb-sub-keep'));
        nestedIframe.setAttribute('data-dgb-sub-iframe', '1');
        nestedIframe.setAttribute('scrolling', 'no');

        const isVerified = (nestedIframe === verifiedGameIframe);
        let cur = nestedIframe;
        while (cur && cur !== document.body && cur.parentElement) {
          const parent = cur.parentElement;
          if (parent !== document.body) {
            parent.setAttribute('data-dgb-sub-keep', '1');
          }
          for (const sibling of parent.children) {
            if (sibling !== cur && sibling.tagName !== 'SCRIPT' && sibling.tagName !== 'STYLE') {
              // Until a child iframe proves it hosts the game <canvas>, soft-hide other
              // iframe-bearing siblings instead of display:none so the real game iframe can
              // still finish loading and send __dgb_has_game_canvas__ to take over!
              const hasOtherIframe =
                !isVerified &&
                (sibling.tagName === 'IFRAME' ||
                  (sibling.querySelector && sibling.querySelector('iframe')));
              sibling.setAttribute(hasOtherIframe ? 'data-dgb-sub-soft-hide' : 'data-dgb-sub-hide', '1');
            }
          }
          cur = parent;
        }
      }
    } finally {
      applying = false;
    }
  };

  window.__DGB_SUBFRAME_APPLY__ = applySubFrame;
  window.__DGB_SET_STRIP__ = (enabled) => {
    window.__DGB_STRIP_ENABLED__ = !!enabled;
    applySubFrame();
  };
  window.__DGB_SET_FIT_MODE__ = (mode) => {
    window.__DGB_FIT_MODE__ = mode === 'fill' ? 'fill' : 'contain';
    applySubFrame();
  };

  const runSub = () => {
    applySubFrame();
    setTimeout(applySubFrame, 300);
    setTimeout(applySubFrame, 1000);
    setTimeout(applySubFrame, 2500);
    setTimeout(applySubFrame, 5000);
  };
  window.addEventListener('resize', scheduleApply, { passive: true });
  new MutationObserver(scheduleApply).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runSub, { once: true });
  } else {
    runSub();
  }
})();
)JS";

std::vector<unsigned char> base64_decode(const std::string& in) {
  static const int kTable[256] = {
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
      52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
      -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
      15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
      -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
      41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1};

  std::vector<unsigned char> out;
  out.reserve((in.size() * 3) / 4);
  int val = 0;
  int valb = -8;
  for (unsigned char c : in) {
    int d = kTable[c];
    if (d == -1) continue;
    val = (val << 6) + d;
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<unsigned char>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

std::string js_escape_single_quote(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 4);
  for (char c : input) {
    if (c == '\'' || c == '\\') out.push_back('\\');
    if (c == '\n' || c == '\r') continue;
    out.push_back(c);
  }
  return out;
}

}  // namespace

DgbClient::DgbClient(bool strip_shell,
                     std::string cookies_export_path,
                     std::string screenshots_dir,
                     bool muted_by_default,
                     bool ui_mode,
                     int initial_width,
                     int initial_height)
    : strip_shell_(strip_shell),
      strip_shell_active_(strip_shell),
      cookies_export_path_(std::move(cookies_export_path)),
      screenshots_dir_(std::move(screenshots_dir)),
      muted_by_default_(muted_by_default),
      ui_mode_(ui_mode),
      initial_width_(initial_width),
      initial_height_(initial_height) {}

bool DgbClient::OnBeforeDownload(
    CefRefPtr<CefBrowser> /*browser*/,
    CefRefPtr<CefDownloadItem> /*download_item*/,
    const CefString& suggested_name,
    CefRefPtr<CefBeforeDownloadCallback> callback) {
  CEF_REQUIRE_UI_THREAD();
  if (callback) {
    callback->Continue(suggested_name, true);
    return true;
  }
  return false;
}

bool DgbClient::OnBeforeUnloadDialog(
    CefRefPtr<CefBrowser> /*browser*/,
    const CefString& /*message_text*/,
    bool /*is_reload*/,
    CefRefPtr<CefJSDialogCallback> callback) {
  CEF_REQUIRE_UI_THREAD();
  if (callback) {
    callback->Continue(true, CefString());
    return true;
  }
  return false;
}

void DgbClient::OnTitleChange(CefRefPtr<CefBrowser> browser,
                              const CefString& title) {
  CEF_REQUIRE_UI_THREAD();
  const std::string utf8 = title.ToString();
  if (shell_hosted_) {
    if (shell_cbs_.on_title_change) {
      shell_cbs_.on_title_change(utf8);
    }
    return;
  }
#if defined(OS_WIN)
  if (browser && browser->GetHost()) {
    CefWindowHandle hwnd = browser->GetHost()->GetWindowHandle();
    if (hwnd) {
      SetWindowTextW(hwnd, title.ToWString().c_str());
    }
  }
#else
  (void)browser;
#endif
  std::fprintf(stdout, "[DGB-CEF] Title: %s\n", utf8.c_str());
  std::fflush(stdout);
}

bool DgbClient::OnConsoleMessage(CefRefPtr<CefBrowser> browser,
                                 cef_log_severity_t level,
                                 const CefString& message,
                                 const CefString& source,
                                 int line) {
  CEF_REQUIRE_UI_THREAD();
  const std::string msg = message.ToString();
  constexpr const char* kPrefix = "[DGB-SIZE] ";
  if (msg.rfind(kPrefix, 0) == 0) {
    const std::string dims = msg.substr(11);
    const auto x_pos = dims.find('x');
    if (x_pos != std::string::npos) {
      const int w = std::atoi(dims.substr(0, x_pos).c_str());
      const int h = std::atoi(dims.substr(x_pos + 1).c_str());
      if (w >= 480 && h >= 300 && w <= 3840 && h <= 2160) {
        const bool first_detect = (detected_game_w_ == 0 && detected_game_h_ == 0);
        detected_game_w_ = w;
        detected_game_h_ = h;
        if (shell_hosted_) {
          if (shell_cbs_.on_game_size_detected) {
            shell_cbs_.on_game_size_detected(w, h);
          }
        } else if (first_detect && !ui_mode_ && !fullscreen_ && browser && browser->GetHost()) {
          resize_window_client_area(browser->GetHost()->GetWindowHandle(), w, h);
          std::fprintf(stdout, "[DGB-CEF] Auto-fitted window client area to %dx%d\n", w, h);
          std::fflush(stdout);
        }
      }
    }
    return true;
  }
  if (level >= LOGSEVERITY_ERROR) {
    std::fprintf(stdout, "[DGB-CEF] [JS-ERR] %s (%s:%d)\n",
                 msg.c_str(), source.ToString().c_str(), line);
    std::fflush(stdout);
  }
  return false;
}

bool DgbClient::OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                              const CefKeyEvent& event,
                              CefEventHandle /*os_event*/,
                              bool* /*is_keyboard_shortcut*/) {
  CEF_REQUIRE_UI_THREAD();
  if (event.type != KEYEVENT_RAWKEYDOWN || !browser || !browser->GetHost()) {
    return false;
  }

  const bool primary =
      (event.modifiers & EVENTFLAG_COMMAND_DOWN) != 0 ||
      (event.modifiers & EVENTFLAG_CONTROL_DOWN) != 0;
  const bool shift = (event.modifiers & EVENTFLAG_SHIFT_DOWN) != 0;
  const bool alt = (event.modifiers & EVENTFLAG_ALT_DOWN) != 0;
  const int vk = event.windows_key_code;

  // F11 or Alt + Enter works even in UI/Library tab when shell-hosted
  if (vk == 0x7A || (alt && !primary && !shift && vk == 0x0D)) {
    if (shell_hosted_ && shell_cbs_.on_toggle_fullscreen) {
      shell_cbs_.on_toggle_fullscreen();
      return true;
    }
    if (!ui_mode_) {
      fullscreen_ = !fullscreen_;
      toggle_window_fullscreen(browser->GetHost()->GetWindowHandle());
      show_osd_toast(browser, fullscreen_ ? "Fullscreen ON (F11 / Alt+Enter)" : "Windowed Mode");
      return true;
    }
  }

  // F12 or Cmd/Ctrl + Shift + I: Open Chromium DevTools inspector window
  if (vk == 0x7B || (primary && shift && !alt && vk == 'I')) {
    CefWindowInfo dev_win;
#if defined(OS_WIN)
    dev_win.SetAsPopup(nullptr, "DMMGameBrowser DevTools");
#endif
    CefBrowserSettings dev_settings;
    browser->GetHost()->ShowDevTools(dev_win, nullptr, dev_settings, CefPoint());
    return true;
  }

  // Cmd/Ctrl + B: Toggle Arc-style left sidebar rail
  if (primary && !shift && !alt && vk == 'B' && shell_hosted_ && shell_cbs_.on_toggle_sidebar) {
    shell_cbs_.on_toggle_sidebar();
    return true;
  }

  // Cmd/Ctrl + W: Close active game tab (never closes the pinned Library tab or whole app)
  if (primary && !shift && !alt && vk == 'W' && shell_hosted_ && shell_cbs_.on_close_active_tab) {
    shell_cbs_.on_close_active_tab();
    return true;
  }

  // Cmd/Ctrl + [ or ]: Cycle previous / next open tab
  if (primary && !shift && !alt && (vk == 0xDB || vk == 0xDD) && shell_hosted_ && shell_cbs_.on_cycle_tab) {
    shell_cbs_.on_cycle_tab(vk == 0xDB ? -1 : 1);
    return true;
  }

  if (ui_mode_) {
    return false;
  }

  // F5 or Cmd/Ctrl + R: Reload
  if (vk == 0x74 || (primary && !shift && vk == 'R')) {
    action_reload();
    return true;
  }

  // Cmd/Ctrl + M: Toggle audio mute
  if (primary && !shift && vk == 'M') {
    action_toggle_mute();
    return true;
  }

  // Cmd/Ctrl + Shift + T: Toggle always-on-top
  if (primary && shift && vk == 'T') {
    if (shell_hosted_ && shell_cbs_.on_toggle_top) {
      shell_cbs_.on_toggle_top();
    } else {
      always_on_top_ = !always_on_top_;
      set_window_always_on_top(browser->GetHost()->GetWindowHandle(), always_on_top_);
      show_osd_toast(browser, always_on_top_ ? "Always on Top: ON" : "Always on Top: OFF");
    }
    return true;
  }

  // Cmd/Ctrl + Shift + H: Boss Key (mute audio immediately + hide/minimize window)
  if (primary && shift && vk == 'H') {
    if (shell_hosted_ && shell_cbs_.on_boss_key) {
      shell_cbs_.on_boss_key();
    } else {
      set_muted(true);
      hide_window_boss_key(browser->GetHost()->GetWindowHandle());
    }
    return true;
  }

  // Cmd/Ctrl + Shift + S: Capture lossless PNG screenshot via CDP
  if (primary && shift && vk == 'S') {
    action_screenshot();
    return true;
  }

  // Cmd/Ctrl + 1: Snap window client area 1:1 to game's native resolution
  if (primary && !shift && vk == '1') {
    action_snap_1x1();
    return true;
  }

  // Cmd/Ctrl + 2: Toggle Fit (aspect-locked full view) vs Fill (edge-to-edge) across all frames
  if (primary && !shift && vk == '2') {
    action_toggle_fit();
    return true;
  }

  // Cmd/Ctrl + Shift + D: Toggle immersive game-only mode across ALL frames
  if (primary && shift && vk == 'D') {
    action_toggle_strip();
    return true;
  }

  // Cmd/Ctrl + Shift + E: Extract innermost game source iframe URL and open it directly full-window
  if (primary && shift && vk == 'E') {
    action_extract_source();
    return true;
  }

  // Alt + Left: Navigate back
  if (alt && !primary && !shift && vk == 0x25 && browser->CanGoBack()) {
    action_back();
    return true;
  }

  return false;
}

CefRefPtr<CefBrowser> DgbClient::primary_browser() const {
  return browsers_.empty() ? nullptr : browsers_.front();
}

void DgbClient::action_back() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (browser && browser->CanGoBack()) {
    browser->GoBack();
    show_osd_toast(browser, "Navigated Back");
  }
}

void DgbClient::action_reload() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (browser) {
    browser->Reload();
    show_osd_toast(browser, "Reloading game...");
  }
}

void DgbClient::action_extract_source() {
  CEF_REQUIRE_UI_THREAD();
  if (auto browser = primary_browser()) {
    extract_and_open_game_source(browser);
  }
}

void DgbClient::action_toggle_strip() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (!browser) return;
  strip_shell_active_ = !strip_shell_active_;
  const std::string flag = strip_shell_active_ ? "true" : "false";
  broadcast_js(browser,
               "if (typeof window.__DGB_SET_STRIP__ === 'function') "
               "window.__DGB_SET_STRIP__(" + flag + ");");
  show_osd_toast(browser, strip_shell_active_ ? "Pure Game Mode: ON (Ctrl+Shift+D)"
                                              : "Full DMM Web Mode: ON (Ctrl+Shift+D)");
  if (shell_cbs_.on_state_changed) shell_cbs_.on_state_changed();
}

void DgbClient::action_toggle_fit() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (!browser) return;
  fill_mode_ = !fill_mode_;
  const std::string mode = fill_mode_ ? "fill" : "contain";
  broadcast_js(browser,
               "if (typeof window.__DGB_SET_FIT_MODE__ === 'function') "
               "window.__DGB_SET_FIT_MODE__('" + mode + "');");
  show_osd_toast(browser, fill_mode_ ? "Scale: Fill Edge-to-Edge (Ctrl+2)"
                                     : "Scale: Fit Aspect-Locked (Ctrl+2)");
  if (shell_cbs_.on_state_changed) shell_cbs_.on_state_changed();
}

void DgbClient::action_snap_1x1() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (!browser || !browser->GetHost()) return;
  const int target_w = detected_game_w_ > 0 ? detected_game_w_ : initial_width_;
  const int target_h = detected_game_h_ > 0 ? detected_game_h_ : initial_height_;
  if (shell_hosted_ && shell_cbs_.on_snap_1x1) {
    shell_cbs_.on_snap_1x1(target_w, target_h);
  } else {
    if (fullscreen_) {
      fullscreen_ = false;
      toggle_window_fullscreen(browser->GetHost()->GetWindowHandle());
    }
    resize_window_client_area(browser->GetHost()->GetWindowHandle(), target_w, target_h);
  }
  show_osd_toast(browser, "Snapped 1:1 (" + std::to_string(target_w) + "x" +
                              std::to_string(target_h) + ")");
}

void DgbClient::set_muted(bool muted) {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  is_muted_ = muted;
  if (browser && browser->GetHost()) {
    browser->GetHost()->SetAudioMuted(muted);
  }
  if (shell_cbs_.on_state_changed) shell_cbs_.on_state_changed();
}

void DgbClient::action_toggle_mute() {
  CEF_REQUIRE_UI_THREAD();
  auto browser = primary_browser();
  if (!browser || !browser->GetHost()) return;
  const bool next_muted = !browser->GetHost()->IsAudioMuted();
  set_muted(next_muted);
  show_osd_toast(browser, next_muted ? "Muted (Cmd/Ctrl+M)" : "Unmuted");
}

void DgbClient::action_screenshot() {
  CEF_REQUIRE_UI_THREAD();
  if (auto browser = primary_browser()) {
    trigger_screenshot(browser);
  }
}

void DgbClient::trigger_screenshot(CefRefPtr<CefBrowser> browser) {
  if (!browser || !browser->GetHost()) return;

  fs::path out_dir = screenshots_dir_.empty()
                         ? (fs::temp_directory_path() / "dgb-screenshots")
                         : fs::path(screenshots_dir_);
  std::error_code ec;
  fs::create_directories(out_dir, ec);

  const auto ts = std::chrono::duration_cast<std::chrono::milliseconds>(
                      std::chrono::system_clock::now().time_since_epoch())
                      .count();
  const fs::path target = out_dir / ("dgb-shot-" + std::to_string(ts) + ".png");

  const int msg_id = next_devtools_id_++;
  pending_screenshots_[msg_id] = target.string();

  const std::string cdp =
      "{\"id\":" + std::to_string(msg_id) +
      ",\"method\":\"Page.captureScreenshot\",\"params\":{\"format\":\"png\"}}";
  browser->GetHost()->SendDevToolsMessage(cdp.data(), cdp.size());
}

void DgbClient::OnDevToolsMethodResult(CefRefPtr<CefBrowser> browser,
                                       int message_id,
                                       bool success,
                                       const void* result,
                                       size_t result_size) {
  CEF_REQUIRE_UI_THREAD();
  auto it = pending_screenshots_.find(message_id);
  if (it == pending_screenshots_.end()) return;
  const std::string target_path = it->second;
  pending_screenshots_.erase(it);

  if (!success || !result || result_size == 0) {
    show_osd_toast(browser, "Screenshot failed");
    return;
  }

  const std::string payload(static_cast<const char*>(result), result_size);
  const std::string marker = "\"data\":\"";
  const auto start = payload.find(marker);
  if (start == std::string::npos) {
    show_osd_toast(browser, "Screenshot parse error");
    return;
  }
  const auto data_begin = start + marker.size();
  const auto data_end = payload.find('"', data_begin);
  if (data_end == std::string::npos) {
    show_osd_toast(browser, "Screenshot parse error");
    return;
  }

  const auto png_bytes = base64_decode(payload.substr(data_begin, data_end - data_begin));
  std::ofstream out(target_path, std::ios::binary | std::ios::trunc);
  if (!out || png_bytes.empty()) {
    show_osd_toast(browser, "Screenshot write failed");
    return;
  }
  out.write(reinterpret_cast<const char*>(png_bytes.data()),
            static_cast<std::streamsize>(png_bytes.size()));
  out.close();

  std::fprintf(stdout, "[DGB-CEF] Screenshot saved (%zu bytes): %s\n",
               png_bytes.size(), target_path.c_str());
  std::fflush(stdout);
  show_osd_toast(browser, "Screenshot saved: " + fs::path(target_path).filename().string());
  if (shell_cbs_.on_screenshot_saved) {
    shell_cbs_.on_screenshot_saved(target_path);
  }
}

void DgbClient::broadcast_js(CefRefPtr<CefBrowser> browser,
                             const std::string& script) {
  if (!browser) return;
  std::vector<CefString> frame_ids;
  browser->GetFrameIdentifiers(frame_ids);
  for (const auto& id : frame_ids) {
    if (auto frame = browser->GetFrameByIdentifier(id)) {
      frame->ExecuteJavaScript(script, "", 0);
    }
  }
}

void DgbClient::extract_and_open_game_source(CefRefPtr<CefBrowser> browser) {
  if (!browser) return;
  auto main_frame = browser->GetMainFrame();
  if (!main_frame) return;

  std::vector<CefString> frame_ids;
  browser->GetFrameIdentifiers(frame_ids);

  std::string best_inner_url;
  std::string best_osapi_url;

  for (const auto& id : frame_ids) {
    auto frame = browser->GetFrameByIdentifier(id);
    if (!frame || frame->IsMain()) continue;
    const std::string url = frame->GetURL().ToString();
    if (url.rfind("http://", 0) != 0 && url.rfind("https://", 0) != 0) continue;
    if (ad_blocker_.should_block_url(url)) continue;
    // Never extract announcement / notice / news / info iframes as the game source
    if (url.find("notice") != std::string::npos ||
        url.find("oshirase") != std::string::npos ||
        url.find("information") != std::string::npos ||
        url.find("/info/") != std::string::npos ||
        url.find("/news/") != std::string::npos ||
        url.find("announce") != std::string::npos) {
      continue;
    }

    if (url.find("osapi.dmm.") != std::string::npos) {
      if (best_osapi_url.empty()) best_osapi_url = url;
    } else if (url.find("kcs2") != std::string::npos) {
      // KanColle direct kcs2 frame is highest priority
      best_inner_url = url;
      break;
    } else if (best_inner_url.empty()) {
      // Any non-DMM game origin (e.g. cloudfront.net Unity WebGL / game CDN)
      best_inner_url = url;
    }
  }

  const std::string target = !best_inner_url.empty() ? best_inner_url : best_osapi_url;
  if (target.empty()) {
    show_osd_toast(browser, "No nested game source frame found on this page");
    return;
  }

  std::fprintf(stdout, "[DGB-CEF] Extracting direct game source URL: %s\n", target.c_str());
  std::fflush(stdout);
  show_osd_toast(browser, "Opening Direct Game Source (Alt+Left to go back)");
  main_frame->LoadURL(target);
}

void DgbClient::show_osd_toast(CefRefPtr<CefBrowser> browser,
                               const std::string& message) {
  if (!browser) return;
  auto frame = browser->GetMainFrame();
  if (!frame) return;
  const std::string safe = js_escape_single_quote(message);
  const std::string script =
      "(() => {"
      "  let el = document.getElementById('__dgb_osd_toast__');"
      "  if (!el) {"
      "    el = document.createElement('div');"
      "    el.id = '__dgb_osd_toast__';"
      "    el.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;"
      "padding:7px 14px;border-radius:6px;background:rgba(24,24,28,0.86);color:#fff;"
      "border:1px solid rgba(255,255,255,0.14);font:600 12.5px/1.4 -apple-system,Segoe UI,sans-serif;"
      "backdrop-filter:blur(12px);pointer-events:none;transition:opacity .2s;';"
      "    document.documentElement.appendChild(el);"
      "  }"
      "  el.textContent = '" + safe + "';"
      "  el.style.opacity = '1';"
      "  clearTimeout(window.__dgb_osd_t__);"
      "  window.__dgb_osd_t__ = setTimeout(() => { el.style.opacity = '0'; }, 1600);"
      "})();";
  frame->ExecuteJavaScript(script, "", 0);
}

bool DgbClient::OnBeforePopup(
    CefRefPtr<CefBrowser> browser,
    CefRefPtr<CefFrame> /*frame*/,
    int /*popup_id*/,
    const CefString& target_url,
    const CefString& /*target_frame_name*/,
    CefLifeSpanHandler::WindowOpenDisposition /*target_disposition*/,
    bool /*user_gesture*/,
    const CefPopupFeatures& /*popupFeatures*/,
    CefWindowInfo& windowInfo,
    CefRefPtr<CefClient>& /*client*/,
    CefBrowserSettings& /*settings*/,
    CefRefPtr<CefDictionaryValue>& /*extra_info*/,
    bool* /*no_javascript_access*/) {
  CEF_REQUIRE_UI_THREAD();
  const std::string url = target_url.ToString();
  // Keep target="_blank" links (e.g. clicking a game from DMM portal) inside
  // the clean Alloy window instead of spawning a Chrome-styled popup window.
  if (!url.empty() && browser && browser->GetMainFrame()) {
    browser->GetMainFrame()->LoadURL(target_url);
    return true;
  }
  windowInfo.runtime_style = CEF_RUNTIME_STYLE_ALLOY;
  return false;
}

void DgbClient::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  browsers_.push_back(browser);
  if (browser && browser->GetHost()) {
    if (!shell_hosted_) {
      // Ensure client (content) area matches exact configured dimensions without OS borders clipping it
      resize_window_client_area(browser->GetHost()->GetWindowHandle(),
                                initial_width_, initial_height_);
    }
    is_muted_ = muted_by_default_;
    if (muted_by_default_) {
      browser->GetHost()->SetAudioMuted(true);
    }
    devtools_regs_[browser->GetIdentifier()] =
        browser->GetHost()->AddDevToolsMessageObserver(this);
  }
  std::fprintf(stdout,
               "[DGB-CEF] Browser created (id=%d, Alloy runtime, shell=%d, client=%dx%d, muted=%d)\n",
               browser->GetIdentifier(), shell_hosted_ ? 1 : 0, initial_width_,
               initial_height_, muted_by_default_ ? 1 : 0);
  std::fflush(stdout);
}

void DgbClient::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  if (browser) {
    devtools_regs_.erase(browser->GetIdentifier());
  }
  for (auto it = browsers_.begin(); it != browsers_.end(); ++it) {
    if ((*it)->IsSame(browser)) {
      browsers_.erase(it);
      break;
    }
  }
  if (browsers_.empty() && shell_hosted_) {
    // Move callback out and clear shell_cbs_ BEFORE invoking so there is ZERO
    // CefRefPtr reference cycle between DgbShellWindow and DgbClient!
    auto cb = std::move(shell_cbs_.on_before_close);
    shell_cbs_ = {};
    if (cb) {
      cb();
    }
    return;
  }
  if (browsers_.empty() && !shell_hosted_) {
    std::fprintf(stdout, "[DGB-CEF] Last window closed (blocked requests=%lld)\n",
                 static_cast<long long>(blocked_count_.load()));
    std::fflush(stdout);
    if (!cookies_export_path_.empty()) {
      export_syncable_cookies_async(cookies_export_path_, [](int) {
        CefQuitMessageLoop();
      });
    } else {
      CefQuitMessageLoop();
    }
  }
}

void DgbClient::OnLoadStart(CefRefPtr<CefBrowser> /*browser*/,
                            CefRefPtr<CefFrame> frame,
                            TransitionType /*transition_type*/) {
  CEF_REQUIRE_UI_THREAD();
  if (!frame || !strip_shell_) return;
  const std::string url = frame->GetURL().ToString();
  if (url.rfind("http://", 0) != 0 && url.rfind("https://", 0) != 0) return;

  // Early injection at navigation commit (runs immediately on DOMContentLoaded instead of
  // waiting seconds for all outer promo images / trackers to finish for OnLoadEnd!).
  if (frame->IsMain()) {
    const bool is_dmm_portal_host =
        url.find("games.dmm.com") != std::string::npos ||
        url.find("games.dmm.co.jp") != std::string::npos;
    frame->ExecuteJavaScript(
        is_dmm_portal_host ? kDmmOuterStripScript : kUniversalSubFrameGameScript,
        url, 0);
  } else {
    frame->ExecuteJavaScript(kUniversalSubFrameGameScript, url, 0);
  }
}

void DgbClient::OnLoadEnd(CefRefPtr<CefBrowser> /*browser*/,
                          CefRefPtr<CefFrame> frame,
                          int httpStatusCode) {
  CEF_REQUIRE_UI_THREAD();
  if (!frame) return;
  const std::string url = frame->GetURL().ToString();

  if (frame->IsMain()) {
    detected_game_w_ = 0;
    detected_game_h_ = 0;
    if (shell_cbs_.on_url_change) {
      shell_cbs_.on_url_change(url);
    }
    std::fprintf(stdout,
                 "[DGB-CEF] Main frame loaded (status=%d, blocked=%lld): %s\n",
                 httpStatusCode,
                 static_cast<long long>(blocked_count_.load()),
                 url.c_str());
    std::fflush(stdout);

    if (strip_shell_) {
      const bool is_dmm_portal_host =
          url.find("games.dmm.com") != std::string::npos ||
          url.find("games.dmm.co.jp") != std::string::npos;
      if (is_dmm_portal_host) {
        frame->ExecuteJavaScript(kDmmOuterStripScript, url, 0);
      } else if (url.rfind("http://", 0) == 0 || url.rfind("https://", 0) == 0) {
        // Direct extracted game source (e.g. osapi / cloudfront / kcs2 opened at top-level)
        frame->ExecuteJavaScript(kUniversalSubFrameGameScript, url, 0);
      }
      if (!strip_shell_active_) {
        frame->ExecuteJavaScript("if (window.__DGB_SET_STRIP__) window.__DGB_SET_STRIP__(false);", url, 0);
      }
      if (fill_mode_) {
        frame->ExecuteJavaScript("if (window.__DGB_SET_FIT_MODE__) window.__DGB_SET_FIT_MODE__('fill');", url, 0);
      }
    }
    return;
  }

  // Universal sub-frame game isolator: strips ALL wrapper bars, promo banners,
  // Discord links & scrollbars at EVERY nesting depth (osapi, cloudfront, kcs2, Unity, PixiJS...)
  if (strip_shell_ &&
      (url.rfind("http://", 0) == 0 || url.rfind("https://", 0) == 0)) {
    frame->ExecuteJavaScript(kUniversalSubFrameGameScript, url, 0);
    if (!strip_shell_active_) {
      frame->ExecuteJavaScript("if (window.__DGB_SET_STRIP__) window.__DGB_SET_STRIP__(false);", url, 0);
    }
    if (fill_mode_) {
      frame->ExecuteJavaScript("if (window.__DGB_SET_FIT_MODE__) window.__DGB_SET_FIT_MODE__('fill');", url, 0);
    }
  }
}

void DgbClient::OnLoadError(CefRefPtr<CefBrowser> /*browser*/,
                            CefRefPtr<CefFrame> frame,
                            ErrorCode errorCode,
                            const CefString& errorText,
                            const CefString& failedUrl) {
  CEF_REQUIRE_UI_THREAD();
  if (errorCode == ERR_ABORTED) return;
  std::fprintf(stdout, "[DGB-CEF] [LOAD-ERR] code=%d (%s) frame=%s url=%s\n",
               static_cast<int>(errorCode),
               errorText.ToString().c_str(),
               (frame && frame->IsMain()) ? "main" : "sub",
               failedUrl.ToString().c_str());
  std::fflush(stdout);
}

CefRefPtr<CefResourceRequestHandler> DgbClient::GetResourceRequestHandler(
    CefRefPtr<CefBrowser> /*browser*/,
    CefRefPtr<CefFrame> /*frame*/,
    CefRefPtr<CefRequest> /*request*/,
    bool /*is_navigation*/,
    bool /*is_download*/,
    const CefString& /*request_initiator*/,
    bool& /*disable_default_handling*/) {
  return strip_shell_ ? this : nullptr;
}

CefResourceRequestHandler::ReturnValue DgbClient::OnBeforeResourceLoad(
    CefRefPtr<CefBrowser> /*browser*/,
    CefRefPtr<CefFrame> /*frame*/,
    CefRefPtr<CefRequest> request,
    CefRefPtr<CefCallback> /*callback*/) {
  if (!strip_shell_) return RV_CONTINUE;

  const std::string url = request->GetURL().ToString();
  if (ad_blocker_.should_block_url(url)) {
    const auto n = blocked_count_.fetch_add(1, std::memory_order_relaxed) + 1;
    if (n <= 16) {
      std::fprintf(stdout, "[DGB-CEF] [BLOCKED #%lld] %s\n",
                   static_cast<long long>(n), url.c_str());
      std::fflush(stdout);
    }
    return RV_CANCEL;
  }
  return RV_CONTINUE;
}

void DgbClient::CloseAllBrowsers(bool force_close) {
  if (!CefCurrentlyOn(TID_UI)) {
    return;
  }
  for (auto& browser : browsers_) {
    browser->GetHost()->CloseBrowser(force_close);
  }
}

}  // namespace dgb::cef
