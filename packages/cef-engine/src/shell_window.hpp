#pragma once

#include <atomic>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include "dgb_app.hpp"
#include "dgb_client.hpp"
#include "include/cef_request_context.h"
#include "include/views/cef_browser_view.h"
#include "include/views/cef_panel.h"
#include "include/views/cef_window.h"
#include "include/views/cef_window_delegate.h"

namespace dgb::cef {

struct ShellTab {
  std::string tab_id;
  std::string title;
  std::string url;
  std::string platform;
  std::string profile_dir;
  bool is_library = false;
  CefRefPtr<CefBrowserView> view;
  CefRefPtr<DgbClient> client;
};

struct ClosingTab {
  CefRefPtr<CefBrowserView> view;
  CefRefPtr<DgbClient> client;
};

class DgbShellWindow : public CefWindowDelegate {
 public:
  static CefRefPtr<DgbShellWindow> Create(const LaunchOptions& opts);
  static void RequestCloseActive();

  explicit DgbShellWindow(const LaunchOptions& opts);
  ~DgbShellWindow() override;

  // CefWindowDelegate
  void OnWindowCreated(CefRefPtr<CefWindow> window) override;
  void OnWindowDestroyed(CefRefPtr<CefWindow> window) override;
  bool CanResize(CefRefPtr<CefWindow> /*window*/) override { return true; }
  bool CanMaximize(CefRefPtr<CefWindow> /*window*/) override { return true; }
  bool CanMinimize(CefRefPtr<CefWindow> /*window*/) override { return true; }
  bool CanClose(CefRefPtr<CefWindow> /*window*/) override;
  cef_runtime_style_t GetWindowRuntimeStyle() override {
    return CEF_RUNTIME_STYLE_ALLOY;
  }

  // Shell commands (always called on CEF UI thread)
  void open_tab(const std::string& tab_id,
                const std::string& title,
                const std::string& url,
                const std::string& platform,
                const std::string& profile_dir,
                int width,
                int height,
                bool muted,
                bool strip_shell);
  void activate_tab(const std::string& tab_id);
  void cycle_tab(int delta);
  void close_tab(const std::string& tab_id);
  void handle_tab_action(const std::string& tab_id, const std::string& action);
  void toggle_fullscreen();
  void toggle_always_on_top();
  void toggle_sidebar();
  void trigger_boss_key();
  void snap_window_to_game_size(int w, int h);
  void apply_proxy(const std::string& proxy_url);
  void request_shutdown();

  void handle_stdin_command_line(const std::string& line);
  void emit_state_event();
  void emit_simple_event(const std::string& event_name,
                         const std::string& tab_id,
                         const std::string& detail);

 private:
  static constexpr int kSidebarExpandedWidth = 224;
  static constexpr int kSidebarCollapsedWidth = 54;

  CefRefPtr<CefRequestContext> get_or_create_context(const std::string& profile_dir);
  void apply_proxy_to_context(CefRefPtr<CefRequestContext> ctx,
                              const std::string& proxy_url);
  ShellTab* find_tab(const std::string& tab_id);
  ShellTab* active_tab();
  void on_client_before_close(DgbClient* client);
  bool has_any_live_browsers() const;
  void update_window_title();
  void start_stdin_reader();
  void schedule_profile_prewarm();

  LaunchOptions opts_;
  CefRefPtr<CefWindow> window_;
  CefRefPtr<CefBrowserView> chrome_view_;
  CefRefPtr<DgbClient> chrome_client_;
  CefRefPtr<CefPanel> content_panel_;
  void* sidebar_delegate_raw_ = nullptr;

  std::vector<ShellTab> tabs_;
  std::vector<ClosingTab> closing_tabs_;
  std::string active_tab_id_ = "library";
  std::string current_proxy_url_;
  bool fullscreen_ = false;
  bool always_on_top_ = false;
  bool sidebar_collapsed_ = false;
  bool closing_ = false;
  std::shared_ptr<std::atomic<bool>> stop_stdin_ = std::make_shared<std::atomic<bool>>(false);

  std::unordered_map<std::string, CefRefPtr<CefRequestContext>> contexts_;

  IMPLEMENT_REFCOUNTING(DgbShellWindow);
};

}  // namespace dgb::cef
