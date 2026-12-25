#pragma once

#include <string>
#include <vector>

#include "include/cef_app.h"
#include "include/cef_browser_process_handler.h"

namespace dgb::cef {

struct LaunchOptions {
  std::string url = "about:blank";
  std::string chrome_url;
  std::string root_cache_dir;
  std::string prewarm_profiles;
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
  bool shell_mode = false;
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

  // Prevent CEF 120+ Chrome Bootstrap from spawning a full Chrome-styled window
  // on duplicate/relaunch singleton events.
  bool OnAlreadyRunningAppRelaunch(
      CefRefPtr<CefCommandLine> command_line,
      const CefString& current_directory) override {
    (void)command_line;
    (void)current_directory;
    return true;
  }

 private:
  LaunchOptions opts_;

  IMPLEMENT_REFCOUNTING(DgbApp);
};

}  // namespace dgb::cef
