#include "dgb_client.hpp"

#include <cstdio>
#include <string>

#if defined(OS_WIN)
#include <windows.h>
#endif

#include "cookie_io.hpp"
#include "include/cef_app.h"
#include "include/wrapper/cef_helpers.h"

namespace dgb::cef {

namespace {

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

}  // namespace

DgbClient::DgbClient(bool strip_shell, std::string cookies_export_path)
    : strip_shell_(strip_shell),
      cookies_export_path_(std::move(cookies_export_path)) {}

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

void DgbClient::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  browsers_.push_back(browser);
  std::fprintf(stdout, "[DGB-CEF] Browser created (id=%d, Alloy runtime)\n",
               browser->GetIdentifier());
  std::fflush(stdout);
}

void DgbClient::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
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
