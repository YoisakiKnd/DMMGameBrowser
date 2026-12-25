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

constexpr const char* kDmmStripScript = R"JS(
(() => {
  if (window.__DGB_SHELL_STRIPPED__) return;
  window.__DGB_SHELL_STRIPPED__ = true;

  const host = location.hostname || '';
  if (!host.endsWith('dmm.co.jp') && !host.endsWith('dmm.com')) return;

  const style = document.createElement('style');
  style.id = 'dgb-strip-style';
  style.textContent = `
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #0b0c10 !important;
    }
    #dmm-ntgnavi-renew, .dmm-ntgnavi, .ntg-header, .ntg-footer,
    .area-naviapp, .area-pickupgame, .area-recommend,
    [class*="banner"], [id*="banner"], [class*="ad-"], [id*="ad-"] {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      overflow: hidden !important;
    }
    iframe#game_frame, iframe[src*="osapi.dmm.com"], iframe[name="game_frame"] {
      position: fixed !important;
      inset: 0 !important;
      margin: auto !important;
      border: 0 !important;
      z-index: 2147483647 !important;
      background: #000 !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  const fitGameFrame = () => {
    const frame =
      document.querySelector('iframe#game_frame') ||
      document.querySelector('iframe[src*="osapi.dmm.com"]') ||
      document.querySelector('iframe[name="game_frame"]');
    if (!frame) return;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    const nativeW = Number(frame.getAttribute('width')) || frame.clientWidth || 1280;
    const nativeH = Number(frame.getAttribute('height')) || frame.clientHeight || 720;
    const scale = Math.min(window.innerWidth / nativeW, window.innerHeight / nativeH);
    frame.style.width = nativeW + 'px';
    frame.style.height = nativeH + 'px';
    frame.style.transformOrigin = 'center center';
    frame.style.transform = 'scale(' + scale.toFixed(4) + ')';
  };

  window.addEventListener('resize', fitGameFrame, { passive: true });
  new MutationObserver(fitGameFrame).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  fitGameFrame();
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
  if (!frame->IsMain()) return;
  const std::string url = frame->GetURL().ToString();
  std::fprintf(stdout,
               "[DGB-CEF] Main frame loaded (status=%d, blocked=%lld): %s\n",
               httpStatusCode,
               static_cast<long long>(blocked_count_.load()),
               url.c_str());
  std::fflush(stdout);

  if (strip_shell_) {
    frame->ExecuteJavaScript(kDmmStripScript, url, 0);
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
