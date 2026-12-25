#include "dgb_app.hpp"

#include <cstdio>
#include <cstdlib>
#include <string>
#include <string_view>

#include "cookie_io.hpp"
#include "dgb_client.hpp"
#include "shell_window.hpp"
#include "include/cef_browser.h"
#include "include/wrapper/cef_helpers.h"

namespace dgb::cef {

namespace {

bool starts_with(std::string_view s, std::string_view prefix) {
  return s.size() >= prefix.size() && s.substr(0, prefix.size()) == prefix;
}

int parse_int_or(std::string_view v, int fallback) {
  std::string tmp(v);
  char* end = nullptr;
  long parsed = std::strtol(tmp.c_str(), &end, 10);
  if (end == tmp.c_str() || *end != '\0') return fallback;
  return static_cast<int>(parsed);
}

}  // namespace

LaunchOptions parse_launch_options(const std::vector<std::string>& args) {
  LaunchOptions opts;
  for (const auto& item : args) {
    std::string_view arg(item);
    if (starts_with(arg, "--dgb-url=")) {
      opts.url = std::string(arg.substr(10));
    } else if (starts_with(arg, "--dgb-chrome-url=")) {
      opts.chrome_url = std::string(arg.substr(17));
    } else if (starts_with(arg, "--dgb-root-cache-dir=")) {
      opts.root_cache_dir = std::string(arg.substr(21));
    } else if (starts_with(arg, "--dgb-prewarm-profiles=")) {
      opts.prewarm_profiles = std::string(arg.substr(23));
    } else if (starts_with(arg, "--dgb-profile-dir=")) {
      opts.profile_dir = std::string(arg.substr(18));
    } else if (starts_with(arg, "--dgb-proxy=")) {
      opts.proxy_server = std::string(arg.substr(12));
    } else if (starts_with(arg, "--dgb-user-agent=")) {
      opts.user_agent = std::string(arg.substr(17));
    } else if (starts_with(arg, "--dgb-cookies-import=")) {
      opts.cookies_import_path = std::string(arg.substr(21));
    } else if (starts_with(arg, "--dgb-cookies-export=")) {
      opts.cookies_export_path = std::string(arg.substr(21));
    } else if (starts_with(arg, "--dgb-screenshots-dir=")) {
      opts.screenshots_dir = std::string(arg.substr(22));
    } else if (arg == "--dgb-muted=1") {
      opts.muted_by_default = true;
    } else if (arg == "--dgb-ui-mode=1") {
      opts.ui_mode = true;
      opts.strip_shell = false;
    } else if (arg == "--dgb-shell-mode=1") {
      opts.shell_mode = true;
    } else if (arg == "--dgb-cookie-only=1") {
      opts.cookie_only = true;
    } else if (starts_with(arg, "--dgb-width=")) {
      opts.width = parse_int_or(arg.substr(12), opts.width);
    } else if (starts_with(arg, "--dgb-height=")) {
      opts.height = parse_int_or(arg.substr(13), opts.height);
    } else if (starts_with(arg, "--dgb-max-cache-mb=")) {
      opts.max_http_cache_mb = parse_int_or(arg.substr(19), opts.max_http_cache_mb);
    } else if (starts_with(arg, "--dgb-v8-max-heap-mb=")) {
      opts.v8_max_heap_mb = parse_int_or(arg.substr(21), opts.v8_max_heap_mb);
    } else if (arg == "--dgb-low-memory=0") {
      opts.low_memory = false;
    } else if (arg == "--dgb-low-memory=1") {
      opts.low_memory = true;
    } else if (arg == "--dgb-strip-shell=0") {
      opts.strip_shell = false;
    } else if (arg == "--dgb-strip-shell=1") {
      opts.strip_shell = true;
    }
  }
  return opts;
}

LaunchOptions parse_launch_options(int argc, char* argv[]) {
  std::vector<std::string> args;
  if (argc > 1) {
    args.reserve(static_cast<size_t>(argc - 1));
    for (int i = 1; i < argc; ++i) {
      if (argv[i]) args.emplace_back(argv[i]);
    }
  }
  return parse_launch_options(args);
}

DgbApp::DgbApp(LaunchOptions opts) : opts_(std::move(opts)) {}

void DgbApp::OnBeforeCommandLineProcessing(
    const CefString& /*process_type*/,
    CefRefPtr<CefCommandLine> command_line) {
#if defined(OS_MAC)
  // Suppress macOS keychain prompt for cleaner automated/isolated runs.
  command_line->AppendSwitch("use-mock-keychain");
#endif

  // Keep WebGL / Wasm / GPU rasterization fast and allow background game tabs
  // to finish booting & keep running expeditions/auto-battle without timer throttling.
  command_line->AppendSwitch("no-first-run");
  command_line->AppendSwitch("no-default-browser-check");
  command_line->AppendSwitch("disable-default-apps");
  command_line->AppendSwitch("disable-breakpad");
  command_line->AppendSwitch("disable-crash-reporter");
  command_line->AppendSwitch("no-pings");
  command_line->AppendSwitch("disable-ipc-flooding-protection");
  command_line->AppendSwitch("ignore-gpu-blocklist");
  command_line->AppendSwitch("enable-webgl");
  command_line->AppendSwitch("enable-gpu-rasterization");
  command_line->AppendSwitch("enable-unsafe-swiftshader");
  command_line->AppendSwitchWithValue("autoplay-policy", "no-user-gesture-required");
  command_line->AppendSwitch("disable-background-timer-throttling");
  command_line->AppendSwitch("disable-renderer-backgrounding");
  command_line->AppendSwitch("disable-backgrounding-occluded-windows");

  // In shell mode, proxy is managed dynamically via CefRequestContext::SetPreference
  // so toggling the split proxy takes effect immediately on all open tabs without restart!
  if (!opts_.shell_mode && !opts_.proxy_server.empty()) {
    command_line->AppendSwitchWithValue("proxy-server", opts_.proxy_server);
  }
  if (!opts_.user_agent.empty()) {
    command_line->AppendSwitchWithValue("user-agent", opts_.user_agent);
  }

  if (opts_.low_memory) {
    // Low-memory Chromium flags tailored for dedicated DMM/FANZA game windows,
    // without crippling V8/Wasm JIT compilation speed (--optimize-for-size removed).
    command_line->AppendSwitchWithValue(
        "disable-features",
        "BackForwardCache,Prerender2,OptimizationHints,MediaRouter,Translate,"
        "CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,AutofillServerCommunication");
    command_line->AppendSwitch("disable-background-networking");
    command_line->AppendSwitch("disable-component-update");
    command_line->AppendSwitch("disable-domain-reliability");
    command_line->AppendSwitch("disable-sync");
    command_line->AppendSwitch("disable-spell-checking");
    command_line->AppendSwitch("disable-extensions");
    command_line->AppendSwitch("disable-site-isolation-trials");
    // In unified multi-tab shell mode, allow up to 4 renderers so Unity WebGL / Wasm
    // boot never blocks the sidebar UI or parallel game tabs.
    command_line->AppendSwitchWithValue("renderer-process-limit",
                                        opts_.shell_mode ? "4" : "2");

    if (opts_.max_http_cache_mb > 0) {
      const int64_t bytes =
          static_cast<int64_t>(opts_.max_http_cache_mb) * 1024 * 1024;
      command_line->AppendSwitchWithValue("disk-cache-size",
                                          std::to_string(bytes));
    }

    if (opts_.v8_max_heap_mb > 0) {
      command_line->AppendSwitchWithValue(
          "js-flags",
          "--max-old-space-size=" + std::to_string(opts_.v8_max_heap_mb));
    }
  }
}

void DgbApp::OnContextInitialized() {
  CEF_REQUIRE_UI_THREAD();

  // Headless quick-batch mode: import and/or export allowlisted cookies and exit immediately.
  if (opts_.cookie_only) {
    auto run_export_then_quit = [export_path = opts_.cookies_export_path]() {
      if (!export_path.empty()) {
        export_syncable_cookies_async(export_path, [](int) {
          CefQuitMessageLoop();
        });
      } else {
        CefQuitMessageLoop();
      }
    };

    if (!opts_.cookies_import_path.empty()) {
      import_syncable_cookies_async(
          opts_.cookies_import_path,
          [run_export_then_quit](int) { run_export_then_quit(); });
    } else {
      run_export_then_quit();
    }
    return;
  }

  if (opts_.shell_mode) {
    DgbShellWindow::Create(opts_);
    return;
  }

  auto open_window = [opts = opts_]() {
    CefWindowInfo window_info;
#if defined(OS_WIN)
    // On Windows, explicitly create a top-level overlapped popup window.
    window_info.SetAsPopup(nullptr, "DMMGameBrowser");
#endif
    // Explicitly use CEF Alloy Runtime style (no Chrome browser chrome/tabs).
    window_info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;
    window_info.bounds.width = opts.width;
    window_info.bounds.height = opts.height;

    CefBrowserSettings browser_settings;
    browser_settings.webgl = STATE_ENABLED;
    // Match WinUI 3 dark Mica backdrop in UI mode, or near-black in game mode.
    browser_settings.background_color = opts.ui_mode
                                            ? CefColorSetARGB(255, 32, 32, 32)
                                            : CefColorSetARGB(255, 11, 12, 16);

    CefRefPtr<DgbClient> client(new DgbClient(
        opts.strip_shell, opts.cookies_export_path, opts.screenshots_dir,
        opts.muted_by_default, opts.ui_mode, opts.width, opts.height));

    std::fprintf(stdout,
                 "[DGB-CEF] Launching Alloy window (%dx%d, lowMemory=%d, stripShell=%d): %s\n",
                 opts.width, opts.height, opts.low_memory ? 1 : 0,
                 opts.strip_shell ? 1 : 0, opts.url.c_str());
    std::fflush(stdout);

    CefBrowserHost::CreateBrowser(window_info, client, opts.url,
                                  browser_settings, nullptr, nullptr);
  };

  if (!opts_.cookies_import_path.empty()) {
    import_syncable_cookies_async(opts_.cookies_import_path,
                                  [open_window](int) { open_window(); });
  } else {
    open_window();
  }
}

}  // namespace dgb::cef
