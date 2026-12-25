#include <csignal>
#include <cstdio>

#include "dgb_app.hpp"
#include "include/cef_app.h"
#include "include/cef_task.h"

namespace {

class QuitMessageLoopTask : public CefTask {
 public:
  void Execute() override { CefQuitMessageLoop(); }

 private:
  IMPLEMENT_REFCOUNTING(QuitMessageLoopTask);
};

void handle_termination_signal(int /*sig*/) {
  CefPostTask(TID_UI, new QuitMessageLoopTask());
}

}  // namespace

int main(int argc, char* argv[]) {
  CefMainArgs main_args(argc, argv);

  const auto opts = dgb::cef::parse_launch_options(argc, argv);
  CefRefPtr<dgb::cef::DgbApp> app(new dgb::cef::DgbApp(opts));

  // Sub-processes (Renderer / GPU / Utility) execute and exit here.
  const int exit_code = CefExecuteProcess(main_args, app.get(), nullptr);
  if (exit_code >= 0) {
    return exit_code;
  }

  std::signal(SIGINT, handle_termination_signal);
  std::signal(SIGTERM, handle_termination_signal);

  CefSettings settings;
  settings.no_sandbox = true;
  settings.log_severity = LOGSEVERITY_ERROR;
  if (!opts.profile_dir.empty()) {
    CefString(&settings.root_cache_path).FromString(opts.profile_dir);
  }

  if (!CefInitialize(main_args, settings, app.get(), nullptr)) {
    std::fprintf(stderr, "[DGB-CEF] CefInitialize failed\n");
    return 1;
  }

  CefRunMessageLoop();
  CefShutdown();
  return 0;
}
