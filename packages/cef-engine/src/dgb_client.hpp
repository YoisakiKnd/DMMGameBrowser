#pragma once

#include <atomic>
#include <list>
#include <string>
#include <unordered_map>

#include "dgb/ad_blocker.hpp"
#include "include/cef_client.h"
#include "include/cef_devtools_message_observer.h"
#include "include/cef_display_handler.h"
#include "include/cef_download_handler.h"
#include "include/cef_keyboard_handler.h"
#include "include/cef_life_span_handler.h"
#include "include/cef_load_handler.h"
#include "include/cef_registration.h"
#include "include/cef_request_handler.h"
#include "include/cef_resource_request_handler.h"

namespace dgb::cef {

class DgbClient : public CefClient,
                  public CefDisplayHandler,
                  public CefDownloadHandler,
                  public CefKeyboardHandler,
                  public CefLifeSpanHandler,
                  public CefLoadHandler,
                  public CefRequestHandler,
                  public CefResourceRequestHandler,
                  public CefDevToolsMessageObserver {
 public:
  explicit DgbClient(bool strip_shell,
                     std::string cookies_export_path = "",
                     std::string screenshots_dir = "",
                     bool muted_by_default = false,
                     bool ui_mode = false,
                     int initial_width = 1280,
                     int initial_height = 760);

  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }
  CefRefPtr<CefDownloadHandler> GetDownloadHandler() override { return this; }
  CefRefPtr<CefKeyboardHandler> GetKeyboardHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }

  // CefDownloadHandler (enables "Save As" dialog for Cookie JSON export in Alloy UI mode)
  bool OnBeforeDownload(CefRefPtr<CefBrowser> browser,
                        CefRefPtr<CefDownloadItem> download_item,
                        const CefString& suggested_name,
                        CefRefPtr<CefBeforeDownloadCallback> callback) override;

  // CefDisplayHandler
  void OnTitleChange(CefRefPtr<CefBrowser> browser,
                     const CefString& title) override;
  bool OnConsoleMessage(CefRefPtr<CefBrowser> browser,
                        cef_log_severity_t level,
                        const CefString& message,
                        const CefString& source,
                        int line) override;

  // CefKeyboardHandler (Cmd/Ctrl+M mute, +Shift+T top, +Shift+H boss-key, +Shift+S screenshot)
  bool OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                     const CefKeyEvent& event,
                     CefEventHandle os_event,
                     bool* is_keyboard_shortcut) override;

  // CefLifeSpanHandler
  bool OnBeforePopup(CefRefPtr<CefBrowser> browser,
                     CefRefPtr<CefFrame> frame,
                     int popup_id,
                     const CefString& target_url,
                     const CefString& target_frame_name,
                     CefLifeSpanHandler::WindowOpenDisposition target_disposition,
                     bool user_gesture,
                     const CefPopupFeatures& popupFeatures,
                     CefWindowInfo& windowInfo,
                     CefRefPtr<CefClient>& client,
                     CefBrowserSettings& settings,
                     CefRefPtr<CefDictionaryValue>& extra_info,
                     bool* no_javascript_access) override;
  void OnAfterCreated(CefRefPtr<CefBrowser> browser) override;
  void OnBeforeClose(CefRefPtr<CefBrowser> browser) override;

  // CefLoadHandler
  void OnLoadEnd(CefRefPtr<CefBrowser> browser,
                 CefRefPtr<CefFrame> frame,
                 int httpStatusCode) override;

  // CefRequestHandler
  CefRefPtr<CefResourceRequestHandler> GetResourceRequestHandler(
      CefRefPtr<CefBrowser> browser,
      CefRefPtr<CefFrame> frame,
      CefRefPtr<CefRequest> request,
      bool is_navigation,
      bool is_download,
      const CefString& request_initiator,
      bool& disable_default_handling) override;

  // CefResourceRequestHandler
  ReturnValue OnBeforeResourceLoad(CefRefPtr<CefBrowser> browser,
                                   CefRefPtr<CefFrame> frame,
                                   CefRefPtr<CefRequest> request,
                                   CefRefPtr<CefCallback> callback) override;

  // CefDevToolsMessageObserver (handles lossless PNG screenshot result)
  void OnDevToolsMethodResult(CefRefPtr<CefBrowser> browser,
                              int message_id,
                              bool success,
                              const void* result,
                              size_t result_size) override;

  void CloseAllBrowsers(bool force_close);
  int64_t blocked_request_count() const { return blocked_count_.load(); }

 private:
  void trigger_screenshot(CefRefPtr<CefBrowser> browser);
  void show_osd_toast(CefRefPtr<CefBrowser> browser, const std::string& message);
  void broadcast_js(CefRefPtr<CefBrowser> browser, const std::string& script);
  void extract_and_open_game_source(CefRefPtr<CefBrowser> browser);

  bool strip_shell_;
  bool strip_shell_active_;
  bool fill_mode_ = false;
  bool fullscreen_ = false;
  std::string cookies_export_path_;
  std::string screenshots_dir_;
  bool muted_by_default_;
  bool ui_mode_;
  int initial_width_ = 1280;
  int initial_height_ = 760;
  int detected_game_w_ = 0;
  int detected_game_h_ = 0;
  bool always_on_top_ = false;
  int next_devtools_id_ = 1;
  dgb::AdBlocker ad_blocker_;
  std::atomic<int64_t> blocked_count_{0};
  std::list<CefRefPtr<CefBrowser>> browsers_;
  std::unordered_map<int, CefRefPtr<CefRegistration>> devtools_regs_;
  std::unordered_map<int, std::string> pending_screenshots_;

  IMPLEMENT_REFCOUNTING(DgbClient);
};

}  // namespace dgb::cef
