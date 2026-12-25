#include "dgb_client.hpp"

#include <chrono>
#include <cstdio>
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

  const host = (location.hostname || '').toLowerCase();
  if (!host.endsWith('dmm.co.jp') && !host.endsWith('dmm.com')) return;

  const STYLE_ID = '__dgb_outer_strip_css__';
  let reportedSize = null;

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
        overflow: hidden !important;
        background: #000000 !important;
      }
      html.dgb-immersive [data-dgb-hide="1"] {
        display: none !important;
        visibility: hidden !important;
      }
      html.dgb-immersive [data-dgb-keep="1"] {
        margin: 0 !important;
        padding: 0 !important;
        background: transparent !important;
        border: 0 !important;
        min-width: 0 !important;
        min-height: 0 !important;
      }
      html.dgb-immersive iframe[data-dgb-game-frame="1"] {
        position: fixed !important;
        left: 50% !important;
        top: 50% !important;
        right: auto !important;
        bottom: auto !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: #000000 !important;
        z-index: 2147483640 !important;
        transform-origin: center center !important;
        display: block !important;
        visibility: visible !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  };

  const findGameFrame = () => {
    const direct =
      document.querySelector('iframe#game_frame') ||
      document.querySelector('iframe[name="game_frame"]') ||
      document.querySelector('iframe[src*="osapi.dmm.com"]');
    if (direct) return direct;

    // Fallback: largest visible iframe (> 500x300) on a play page
    if (!location.pathname.includes('/play/') && !location.pathname.includes('/game/')) {
      return null;
    }
    let best = null;
    let bestArea = 0;
    for (const f of document.querySelectorAll('iframe')) {
      const w = Number(f.getAttribute('width')) || f.clientWidth || 0;
      const h = Number(f.getAttribute('height')) || f.clientHeight || 0;
      if (w >= 500 && h >= 300 && w * h > bestArea) {
        best = f;
        bestArea = w * h;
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
    if (!window.__DGB_STRIP_ENABLED__) {
      clearMarkers();
      return;
    }

    const frame = findGameFrame();
    if (!frame || !document.body) return;

    ensureStyle();
    document.documentElement.classList.add('dgb-immersive');
    frame.setAttribute('data-dgb-game-frame', '1');

    // Mark ancestor chain to keep and hide every sibling (strips DMM navbar, sidebars, env text, footers)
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

    let nativeW = reportedSize?.width || Number(frame.getAttribute('width')) || frame.clientWidth || 1200;
    let nativeH = reportedSize?.height || Number(frame.getAttribute('height')) || frame.clientHeight || 720;

    // KanColle & classic DMM 1200x720 games often wrap an oversized iframe height (e.g. 900-1000px)
    // for bottom buttons/whitespace; default to 1200x720 until inner frame reports exact canvas size.
    if (!reportedSize && (location.href.includes('kancolle') || (nativeW === 1200 && nativeH > 760))) {
      nativeW = 1200;
      nativeH = 720;
    }

    const scale = Math.min(window.innerWidth / nativeW, window.innerHeight / nativeH);
    frame.style.width = nativeW + 'px';
    frame.style.height = nativeH + 'px';
    frame.style.transform = 'translate(-50%, -50%) scale(' + scale.toFixed(5) + ')';
  };

  window.__DGB_APPLY_STRIP__ = applyStrip;
  window.__DGB_TOGGLE_STRIP__ = () => {
    window.__DGB_STRIP_ENABLED__ = !window.__DGB_STRIP_ENABLED__;
    applyStrip();
    const frame = findGameFrame();
    if (frame && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage({ __dgbSetStrip: window.__DGB_STRIP_ENABLED__ }, '*');
      } catch {}
    }
    return window.__DGB_STRIP_ENABLED__;
  };

  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (data && data.__dgbGameSize && Number(data.width) >= 320 && Number(data.height) >= 240) {
      reportedSize = { width: Math.round(Number(data.width)), height: Math.round(Number(data.height)) };
      applyStrip();
    }
  });

  window.addEventListener('resize', applyStrip, { passive: true });
  new MutationObserver(applyStrip).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  applyStrip();
})();
)JS";

constexpr const char* kDmmInnerStripScript = R"JS(
(() => {
  if (window.__DGB_INNER_STRIP_INIT__) return;
  window.__DGB_INNER_STRIP_INIT__ = true;
  let enabled = true;

  const STYLE_ID = '__dgb_inner_strip_css__';
  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      html.dgb-inner-clean,
      html.dgb-inner-clean body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: 100% !important;
        overflow: hidden !important;
        background: #000000 !important;
      }
      html.dgb-inner-clean [data-dgb-inner-hide="1"] {
        display: none !important;
        visibility: hidden !important;
        height: 0 !important;
      }
      html.dgb-inner-clean [data-dgb-inner-keep="1"] {
        margin: 0 !important;
        padding: 0 !important;
        background: #000000 !important;
        border: 0 !important;
      }
      html.dgb-inner-clean [data-dgb-inner-target="1"] {
        position: fixed !important;
        left: 0 !important;
        top: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: #000000 !important;
        display: block !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  };

  const findInnerTarget = () => {
    const specific =
      document.querySelector('iframe#htmlWrap') ||
      document.querySelector('iframe[src*="kcs2"]') ||
      document.querySelector('#game_frame') ||
      document.querySelector('#flashWrap iframe') ||
      document.querySelector('#htmlWrap');
    if (specific) return specific;

    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('iframe, canvas')) {
      const rect = el.getBoundingClientRect();
      const w = Number(el.getAttribute('width')) || rect.width || 0;
      const h = Number(el.getAttribute('height')) || rect.height || 0;
      if (w >= 480 && h >= 300 && w * h > bestArea) {
        best = el;
        bestArea = w * h;
      }
    }
    return best;
  };

  const clearInner = () => {
    document.documentElement.classList.remove('dgb-inner-clean');
    document.querySelectorAll('[data-dgb-inner-hide]').forEach((el) => el.removeAttribute('data-dgb-inner-hide'));
    document.querySelectorAll('[data-dgb-inner-keep]').forEach((el) => el.removeAttribute('data-dgb-inner-keep'));
    document.querySelectorAll('[data-dgb-inner-target]').forEach((el) => el.removeAttribute('data-dgb-inner-target'));
  };

  const applyInner = () => {
    if (!enabled) {
      clearInner();
      return;
    }
    const target = findInnerTarget();
    if (!target || !document.body) return;

    ensureStyle();
    document.documentElement.classList.add('dgb-inner-clean');
    target.setAttribute('data-dgb-inner-target', '1');

    // Keep ancestor chain of the actual game canvas/iframe and hide spacing_top + bottom bar + whitespace
    let cur = target;
    while (cur && cur !== document.body && cur.parentElement) {
      const parent = cur.parentElement;
      if (parent !== document.body) {
        parent.setAttribute('data-dgb-inner-keep', '1');
      }
      for (const sibling of parent.children) {
        if (sibling !== cur) {
          sibling.setAttribute('data-dgb-inner-hide', '1');
        }
      }
      cur = parent;
    }

    const rect = target.getBoundingClientRect();
    const w = Number(target.getAttribute('width')) || Math.round(rect.width) || 1200;
    const h = Number(target.getAttribute('height')) || Math.round(rect.height) || 720;
    if (w >= 480 && h >= 300) {
      try {
        window.top.postMessage({ __dgbGameSize: true, width: w, height: h }, '*');
      } catch {}
    }
  };

  window.addEventListener('message', (ev) => {
    if (ev.data && typeof ev.data.__dgbSetStrip === 'boolean') {
      enabled = ev.data.__dgbSetStrip;
      applyInner();
    }
  });

  new MutationObserver(applyInner).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  applyInner();
  setTimeout(applyInner, 800);
  setTimeout(applyInner, 2200);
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
                     bool ui_mode)
    : strip_shell_(strip_shell),
      cookies_export_path_(std::move(cookies_export_path)),
      screenshots_dir_(std::move(screenshots_dir)),
      muted_by_default_(muted_by_default),
      ui_mode_(ui_mode) {}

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

void DgbClient::OnTitleChange(CefRefPtr<CefBrowser> browser,
                              const CefString& title) {
  CEF_REQUIRE_UI_THREAD();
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
  std::fprintf(stdout, "[DGB-CEF] Title: %s\n", title.ToString().c_str());
  std::fflush(stdout);
}

bool DgbClient::OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                              const CefKeyEvent& event,
                              CefEventHandle /*os_event*/,
                              bool* /*is_keyboard_shortcut*/) {
  CEF_REQUIRE_UI_THREAD();
  if (ui_mode_ || event.type != KEYEVENT_RAWKEYDOWN || !browser || !browser->GetHost()) {
    return false;
  }

  const bool primary =
      (event.modifiers & EVENTFLAG_COMMAND_DOWN) != 0 ||
      (event.modifiers & EVENTFLAG_CONTROL_DOWN) != 0;
  const bool shift = (event.modifiers & EVENTFLAG_SHIFT_DOWN) != 0;
  const int vk = event.windows_key_code;

  // F5 or Cmd/Ctrl + R: Reload
  if (vk == 0x74 || (primary && !shift && vk == 'R')) {
    browser->Reload();
    show_osd_toast(browser, "Reloading game...");
    return true;
  }

  // Cmd/Ctrl + M: Toggle audio mute
  if (primary && !shift && vk == 'M') {
    const bool next_muted = !browser->GetHost()->IsAudioMuted();
    browser->GetHost()->SetAudioMuted(next_muted);
    std::fprintf(stdout, "[DGB-CEF] Audio muted=%d\n", next_muted ? 1 : 0);
    std::fflush(stdout);
    show_osd_toast(browser, next_muted ? "Muted (Cmd/Ctrl+M)" : "Unmuted");
    return true;
  }

  // Cmd/Ctrl + Shift + T: Toggle always-on-top
  if (primary && shift && vk == 'T') {
    always_on_top_ = !always_on_top_;
    set_window_always_on_top(browser->GetHost()->GetWindowHandle(), always_on_top_);
    std::fprintf(stdout, "[DGB-CEF] AlwaysOnTop=%d\n", always_on_top_ ? 1 : 0);
    std::fflush(stdout);
    show_osd_toast(browser, always_on_top_ ? "Always on Top: ON" : "Always on Top: OFF");
    return true;
  }

  // Cmd/Ctrl + Shift + H: Boss Key (mute audio immediately + hide/minimize window)
  if (primary && shift && vk == 'H') {
    browser->GetHost()->SetAudioMuted(true);
    hide_window_boss_key(browser->GetHost()->GetWindowHandle());
    std::fprintf(stdout, "[DGB-CEF] Boss key triggered (muted & hidden)\n");
    std::fflush(stdout);
    return true;
  }

  // Cmd/Ctrl + Shift + S: Capture lossless PNG screenshot via CDP
  if (primary && shift && vk == 'S') {
    trigger_screenshot(browser);
    return true;
  }

  // Cmd/Ctrl + Shift + D: Toggle immersive shell-stripping on/off (useful for DMM top-up / notices)
  if (primary && shift && vk == 'D') {
    if (auto frame = browser->GetMainFrame()) {
      frame->ExecuteJavaScript(
          "if (typeof window.__DGB_TOGGLE_STRIP__ === 'function') window.__DGB_TOGGLE_STRIP__();",
          "", 0);
    }
    show_osd_toast(browser, "Toggled Clean Game Mode (Cmd/Ctrl+Shift+D)");
    return true;
  }

  return false;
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
    if (muted_by_default_) {
      browser->GetHost()->SetAudioMuted(true);
    }
    devtools_regs_[browser->GetIdentifier()] =
        browser->GetHost()->AddDevToolsMessageObserver(this);
  }
  std::fprintf(stdout,
               "[DGB-CEF] Browser created (id=%d, Alloy runtime, muted=%d)\n",
               browser->GetIdentifier(), muted_by_default_ ? 1 : 0);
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
  if (browsers_.empty()) {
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

void DgbClient::OnLoadEnd(CefRefPtr<CefBrowser> /*browser*/,
                          CefRefPtr<CefFrame> frame,
                          int httpStatusCode) {
  CEF_REQUIRE_UI_THREAD();
  if (!frame) return;
  const std::string url = frame->GetURL().ToString();

  if (frame->IsMain()) {
    std::fprintf(stdout,
                 "[DGB-CEF] Main frame loaded (status=%d, blocked=%lld): %s\n",
                 httpStatusCode,
                 static_cast<long long>(blocked_count_.load()),
                 url.c_str());
    std::fflush(stdout);

    if (strip_shell_) {
      frame->ExecuteJavaScript(kDmmOuterStripScript, url, 0);
    }
    return;
  }

  // Sub-frame cleanup (e.g. osapi.dmm.com wrapper inside KanColle & other DMM games)
  if (strip_shell_ && url.find("osapi.dmm.com") != std::string::npos) {
    frame->ExecuteJavaScript(kDmmInnerStripScript, url, 0);
  }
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
    blocked_count_.fetch_add(1, std::memory_order_relaxed);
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
