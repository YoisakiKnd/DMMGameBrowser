#pragma once

#include <string>
#include <vector>

#include "include/cef_app.h"
#include "include/cef_browser_process_handler.h"

namespace dgb::cef {

struct LaunchOptions {
  std::string url = "about:blank";
  std::string profile_dir;
  std::string proxy_server;
  std::string user_agent;
  std::string cookies_import_path;
  std::string cookies_export_path;
  std::string screenshots_dir;
  int width = 1280;
  int height = 760;
  int max_http_cache_mb = 128;
  int v8_max_heap_mb = 1024;
  bool low_memory = true;
  bool strip_shell = true;
  bool muted_by_default = false;
  bool cookie_only = false;
  bool ui_mode = false;
};

LaunchOptions parse_launch_options(const std::vector<std::string>& args);
LaunchOptions parse_launch_options(int argc, char* argv[]);

class DgbApp : public CefApp, public CefBrowserProcessHandler {
 public:
  explicit DgbApp(LaunchOptions opts);

  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override {
    return this;
  }

  void OnBeforeCommandLineProcessing(
      const CefString& process_type,
      CefRefPtr<CefCommandLine> command_line) override;

  void OnContextInitialized() override;

 private:
  LaunchOptions opts_;

  IMPLEMENT_REFCOUNTING(DgbApp);
};

}  // namespace dgb::cef
