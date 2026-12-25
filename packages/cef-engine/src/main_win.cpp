#include <windows.h>
#include <shellapi.h>

#include <cstdio>
#include <string>
#include <vector>

#include "dgb_app.hpp"
#include "include/cef_app.h"

namespace {

std::string wide_to_utf8(const wchar_t* wstr) {
  if (!wstr || !*wstr) return {};
  const int size = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, nullptr, 0, nullptr, nullptr);
  if (size <= 1) return {};
  std::string out(static_cast<size_t>(size - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, -1, out.data(), size, nullptr, nullptr);
  return out;
}

std::vector<std::string> collect_utf8_args() {
  std::vector<std::string> args;
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (!argv) return args;
  if (argc > 1) {
    args.reserve(static_cast<size_t>(argc - 1));
    for (int i = 1; i < argc; ++i) {
      args.push_back(wide_to_utf8(argv[i]));
    }
  }
  LocalFree(argv);
  return args;
}

void enable_high_dpi() {
  using SetDpiCtxFn = BOOL(WINAPI*)(DPI_AWARENESS_CONTEXT);
  HMODULE user32 = GetModuleHandleW(L"user32.dll");
  if (!user32) return;
  auto fn = reinterpret_cast<SetDpiCtxFn>(
      GetProcAddress(user32, "SetProcessDpiAwarenessContext"));
  if (fn) {
    fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  }
}

}  // namespace

int APIENTRY wWinMain(HINSTANCE hInstance,
                      HINSTANCE /*hPrevInstance*/,
                      LPTSTR /*lpCmdLine*/,
                      int /*nCmdShow*/) {
  CefMainArgs main_args(hInstance);
  enable_high_dpi();

  const auto opts = dgb::cef::parse_launch_options(collect_utf8_args());
  CefRefPtr<dgb::cef::DgbApp> app(new dgb::cef::DgbApp(opts));

  // Sub-processes (Renderer / GPU / Utility) execute and exit here.
  const int exit_code = CefExecuteProcess(main_args, app.get(), nullptr);
  if (exit_code >= 0) {
    return exit_code;
  }

  CefSettings settings;
  settings.no_sandbox = true;
  settings.log_severity = LOGSEVERITY_ERROR;
  const std::string root_cache =
      !opts.root_cache_dir.empty() ? opts.root_cache_dir : opts.profile_dir;
  if (!root_cache.empty()) {
    CefString(&settings.root_cache_path).FromString(root_cache);
  }

  if (!CefInitialize(main_args, settings, app.get(), nullptr)) {
    std::fprintf(stderr, "[DGB-CEF] CefInitialize failed\n");
    return 1;
  }

  CefRunMessageLoop();
  CefShutdown();
  return 0;
}
