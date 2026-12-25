#include "shell_window.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <functional>
#include <iostream>
#include <thread>
#include <unordered_map>

#include "include/cef_app.h"
#include "include/cef_task.h"
#include "include/views/cef_box_layout.h"
#include "include/views/cef_browser_view_delegate.h"
#include "include/views/cef_display.h"
#include "include/views/cef_fill_layout.h"
#include "include/wrapper/cef_helpers.h"

#if defined(OS_WIN)
#include <windows.h>
#endif

namespace dgb::cef {

namespace {

namespace fs = std::filesystem;

class ClosureTask : public CefTask {
 public:
  explicit ClosureTask(std::function<void()> fn) : fn_(std::move(fn)) {}
  void Execute() override {
    if (fn_) fn_();
  }

 private:
  std::function<void()> fn_;
  IMPLEMENT_REFCOUNTING(ClosureTask);
};

class FixedWidthBrowserDelegate : public CefBrowserViewDelegate {
 public:
  explicit FixedWidthBrowserDelegate(int width) : width_(width) {}

  void set_width(int width) { width_ = width; }

  CefSize GetPreferredSize(CefRefPtr<CefView> /*view*/) override {
    return CefSize(width_, 760);
  }

  CefSize GetMinimumSize(CefRefPtr<CefView> /*view*/) override {
    return CefSize(width_, 360);
  }

  CefSize GetMaximumSize(CefRefPtr<CefView> /*view*/) override {
    return CefSize(width_, 10000);
  }

  cef_runtime_style_t GetBrowserRuntimeStyle() override {
    return CEF_RUNTIME_STYLE_ALLOY;
  }

 private:
  int width_;
  IMPLEMENT_REFCOUNTING(FixedWidthBrowserDelegate);
};

class ContentBrowserDelegate : public CefBrowserViewDelegate {
 public:
  cef_runtime_style_t GetBrowserRuntimeStyle() override {
    return CEF_RUNTIME_STYLE_ALLOY;
  }

 private:
  IMPLEMENT_REFCOUNTING(ContentBrowserDelegate);
};

std::string json_escape(const std::string& in) {
  std::string out;
  out.reserve(in.size() + 8);
  for (unsigned char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

// Lightweight flat JSON object parser (no exceptions, no external deps).
// Supports string, number, and boolean values for shell IPC commands.
std::unordered_map<std::string, std::string> parse_flat_json(const std::string& src) {
  std::unordered_map<std::string, std::string> out;
  size_t i = 0;
  const size_t n = src.size();

  auto skip_ws = [&]() {
    while (i < n && (src[i] == ' ' || src[i] == '\t' || src[i] == '\r' || src[i] == '\n')) ++i;
  };

  auto parse_string = [&]() -> std::string {
    std::string s;
    if (i >= n || src[i] != '"') return s;
    ++i;
    while (i < n && src[i] != '"') {
      if (src[i] == '\\' && i + 1 < n) {
        ++i;
        char c = src[i++];
        switch (c) {
          case '"': s.push_back('"'); break;
          case '\\': s.push_back('\\'); break;
          case '/': s.push_back('/'); break;
          case 'n': s.push_back('\n'); break;
          case 'r': s.push_back('\r'); break;
          case 't': s.push_back('\t'); break;
          case 'u': {
            if (i + 4 <= n) {
              char hex[5] = {src[i], src[i + 1], src[i + 2], src[i + 3], '\0'};
              unsigned long cp = std::strtoul(hex, nullptr, 16);
              i += 4;
              if (cp < 0x80) {
                s.push_back(static_cast<char>(cp));
              } else if (cp < 0x800) {
                s.push_back(static_cast<char>(0xC0 | (cp >> 6)));
                s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
              } else {
                s.push_back(static_cast<char>(0xE0 | (cp >> 12)));
                s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
                s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
              }
            }
            break;
          }
          default: s.push_back(c); break;
        }
      } else {
        s.push_back(src[i++]);
      }
    }
    if (i < n && src[i] == '"') ++i;
    return s;
  };

  skip_ws();
  if (i >= n || src[i] != '{') return out;
  ++i;

  while (i < n) {
    skip_ws();
    if (i >= n || src[i] == '}') break;
    if (src[i] == ',') {
      ++i;
      continue;
    }
    if (src[i] != '"') break;
    std::string key = parse_string();
    skip_ws();
    if (i >= n || src[i] != ':') break;
    ++i;
    skip_ws();
    std::string val;
    if (i < n && src[i] == '"') {
      val = parse_string();
    } else {
      const size_t start = i;
      while (i < n && src[i] != ',' && src[i] != '}' &&
             src[i] != ' ' && src[i] != '\t' && src[i] != '\r' && src[i] != '\n') {
        ++i;
      }
      val = src.substr(start, i - start);
    }
    if (!key.empty()) {
      out[std::move(key)] = std::move(val);
    }
  }
  return out;
}

int parse_int_map(const std::unordered_map<std::string, std::string>& m,
                  const std::string& key,
                  int fallback) {
  auto it = m.find(key);
  if (it == m.end() || it->second.empty()) return fallback;
  char* end = nullptr;
  long v = std::strtol(it->second.c_str(), &end, 10);
  if (end == it->second.c_str()) return fallback;
  return static_cast<int>(v);
}

bool parse_bool_map(const std::unordered_map<std::string, std::string>& m,
                    const std::string& key,
                    bool fallback) {
  auto it = m.find(key);
  if (it == m.end()) return fallback;
  if (it->second == "true" || it->second == "1") return true;
  if (it->second == "false" || it->second == "0") return false;
  return fallback;
}

std::string get_str_map(const std::unordered_map<std::string, std::string>& m,
                        const std::string& key,
                        const std::string& fallback = "") {
  auto it = m.find(key);
  return it != m.end() ? it->second : fallback;
}

}  // namespace

namespace {

DgbShellWindow* g_active_shell = nullptr;

}  // namespace

CefRefPtr<DgbShellWindow> DgbShellWindow::Create(const LaunchOptions& opts) {
  CEF_REQUIRE_UI_THREAD();
  CefRefPtr<DgbShellWindow> shell(new DgbShellWindow(opts));
  CefWindow::CreateTopLevelWindow(shell);
  return shell;
}

void DgbShellWindow::RequestCloseActive() {
  if (!CefCurrentlyOn(TID_UI)) {
    CefPostTask(TID_UI, new ClosureTask([]() { DgbShellWindow::RequestCloseActive(); }));
    return;
  }
  if (g_active_shell) {
    g_active_shell->request_shutdown();
  } else {
    CefQuitMessageLoop();
  }
}

DgbShellWindow::DgbShellWindow(const LaunchOptions& opts)
    : opts_(opts), current_proxy_url_(opts.proxy_server) {
  g_active_shell = this;
}

DgbShellWindow::~DgbShellWindow() {
  if (g_active_shell == this) {
    g_active_shell = nullptr;
  }
  if (stop_stdin_) {
    stop_stdin_->store(true);
  }
}

void DgbShellWindow::OnWindowCreated(CefRefPtr<CefWindow> window) {
  CEF_REQUIRE_UI_THREAD();
  window_ = window;
  window_->SetTitle("DMMGameBrowser");

  CefBoxLayoutSettings layout_settings;
  layout_settings.horizontal = true;
  layout_settings.between_child_spacing = 0;
  layout_settings.cross_axis_alignment = CEF_AXIS_ALIGNMENT_STRETCH;
  auto box = window_->SetToBoxLayout(layout_settings);

  CefBrowserSettings chrome_settings;
  chrome_settings.webgl = STATE_ENABLED;
  chrome_settings.background_color = CefColorSetARGB(255, 24, 24, 27);

  // Use global request context for localhost UI sidebar & library content
  auto global_ctx = CefRequestContext::GetGlobalContext();
  if (!current_proxy_url_.empty()) {
    apply_proxy_to_context(global_ctx, current_proxy_url_);
  }

  // 1. Arc-style Single Left Sidebar Rail (224px expanded / 54px collapsed)
  const std::string chrome_url =
      !opts_.chrome_url.empty() ? opts_.chrome_url : opts_.url;
  chrome_client_ = new DgbClient(
      false, "", opts_.screenshots_dir, false, true, kSidebarExpandedWidth, opts_.height);
  chrome_client_->set_shell_hosted(true);
  {
    ShellTabCallbacks chrome_cbs;
    chrome_cbs.on_toggle_fullscreen = [this]() { toggle_fullscreen(); };
    chrome_cbs.on_toggle_sidebar = [this]() { toggle_sidebar(); };
    chrome_cbs.on_close_active_tab = [this]() {
      if (active_tab_id_ != "library") close_tab(active_tab_id_);
    };
    chrome_cbs.on_cycle_tab = [this](int delta) { cycle_tab(delta); };
    DgbClient* raw_chrome = chrome_client_.get();
    chrome_cbs.on_before_close = [this, raw_chrome]() { on_client_before_close(raw_chrome); };
    chrome_client_->set_shell_callbacks(std::move(chrome_cbs));
  }
  auto* rail_delegate = new FixedWidthBrowserDelegate(kSidebarExpandedWidth);
  sidebar_delegate_raw_ = rail_delegate;
  chrome_view_ = CefBrowserView::CreateBrowserView(
      chrome_client_, chrome_url, chrome_settings, nullptr, global_ctx,
      rail_delegate);

  // 2. Main Content Panel (holds Library / Sync / Settings OR full-height active Game Tab)
  content_panel_ = CefPanel::CreatePanel(nullptr);
  content_panel_->SetToFillLayout();

  // Create default pinned Library content view
  CefBrowserSettings lib_settings;
  lib_settings.webgl = STATE_ENABLED;
  lib_settings.background_color = CefColorSetARGB(255, 28, 28, 31);

  CefRefPtr<DgbClient> lib_client(new DgbClient(
      false, "", opts_.screenshots_dir, false, true, opts_.width, opts_.height));
  lib_client->set_shell_hosted(true);
  ShellTabCallbacks lib_cbs;
  lib_cbs.on_toggle_fullscreen = [this]() { toggle_fullscreen(); };
  lib_cbs.on_toggle_sidebar = [this]() { toggle_sidebar(); };
  lib_cbs.on_close_active_tab = [this]() {
    if (active_tab_id_ != "library") close_tab(active_tab_id_);
  };
  lib_cbs.on_cycle_tab = [this](int delta) { cycle_tab(delta); };
  DgbClient* raw_lib = lib_client.get();
  lib_cbs.on_before_close = [this, raw_lib]() { on_client_before_close(raw_lib); };
  lib_client->set_shell_callbacks(std::move(lib_cbs));

  auto lib_view = CefBrowserView::CreateBrowserView(
      lib_client, opts_.url, lib_settings, nullptr, global_ctx,
      new ContentBrowserDelegate());

  content_panel_->AddChildView(lib_view);

  ShellTab lib_tab;
  lib_tab.tab_id = "library";
  lib_tab.title = "游戏库";
  lib_tab.url = opts_.url;
  lib_tab.platform = "library";
  lib_tab.is_library = true;
  lib_tab.view = lib_view;
  lib_tab.client = lib_client;
  tabs_.push_back(std::move(lib_tab));
  active_tab_id_ = "library";

  window_->AddChildView(chrome_view_);
  window_->AddChildView(content_panel_);
  box->SetFlexForView(chrome_view_, 0);
  box->SetFlexForView(content_panel_, 1);

  window_->CenterWindow(CefSize(opts_.width + kSidebarExpandedWidth, opts_.height));
  window_->Show();

#if defined(OS_WIN)
  if (HWND hwnd = window_->GetWindowHandle()) {
    HINSTANCE hinst = GetModuleHandleW(nullptr);
    HICON hbig = static_cast<HICON>(
        LoadImageW(hinst, MAKEINTRESOURCEW(101), IMAGE_ICON, 256, 256, LR_DEFAULTCOLOR));
    HICON hsmall = static_cast<HICON>(
        LoadImageW(hinst, MAKEINTRESOURCEW(101), IMAGE_ICON, 32, 32, LR_DEFAULTCOLOR));
    if (hbig) SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(hbig));
    if (hsmall) SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(hsmall));
  }
#endif

  std::fprintf(stdout,
               "[DGB-CEF] Unified multi-tab Alloy shell ready (%dx%d, chrome=%s)\n",
               opts_.width, opts_.height, chrome_url.c_str());
  std::fflush(stdout);

  emit_state_event();
  start_stdin_reader();
  schedule_profile_prewarm();
}

void DgbShellWindow::schedule_profile_prewarm() {
  if (opts_.prewarm_profiles.empty()) return;
  CefRefPtr<DgbShellWindow> self(this);
  // Pre-warm RequestContext(s) 350ms after window is visible so initial UI startup
  // stays instant while the first game launch hits an already-warm profile context!
  CefPostDelayedTask(
      TID_UI,
      new ClosureTask([self]() {
        if (self->closing_ || !self->window_) return;
        const std::string& raw = self->opts_.prewarm_profiles;
        size_t start = 0;
        while (start < raw.size()) {
          size_t comma = raw.find(',', start);
          std::string dir = (comma == std::string::npos)
                                ? raw.substr(start)
                                : raw.substr(start, comma - start);
          if (!dir.empty()) {
            self->get_or_create_context(dir);
            std::fprintf(stdout, "[DGB-CEF] Pre-warmed profile context: %s\n", dir.c_str());
            std::fflush(stdout);
          }
          if (comma == std::string::npos) break;
          start = comma + 1;
        }
      }),
      350);
}

bool DgbShellWindow::has_any_live_browsers() const {
  if (chrome_client_ && chrome_client_->primary_browser()) return true;
  for (const auto& t : tabs_) {
    if (t.client && t.client->primary_browser()) return true;
  }
  for (const auto& c : closing_tabs_) {
    if (c.client && c.client->primary_browser()) return true;
  }
  return false;
}

void DgbShellWindow::on_client_before_close(DgbClient* client) {
  CEF_REQUIRE_UI_THREAD();
  if (!client) return;

  // Defer view removal to the next UI loop tick so CefBrowserView / WebContents
  // has completely unwound off the OnBeforeClose() stack (prevents SIGTRAP!).
  CefRefPtr<CefBrowserView> view_to_remove;
  for (auto it = closing_tabs_.begin(); it != closing_tabs_.end(); ++it) {
    if (it->client.get() == client) {
      view_to_remove = it->view;
      closing_tabs_.erase(it);
      break;
    }
  }

  if (view_to_remove) {
    CefRefPtr<DgbShellWindow> self(this);
    CefPostTask(TID_UI, new ClosureTask([self, view_to_remove]() {
      if (!self->closing_ && self->content_panel_) {
        self->content_panel_->RemoveChildView(view_to_remove);
        self->content_panel_->Layout();
      }
    }));
  }
}

void DgbShellWindow::request_shutdown() {
  CEF_REQUIRE_UI_THREAD();
  if (stop_stdin_) {
    stop_stdin_->store(true);
  }
  if (closing_) return;
  closing_ = true;
  if (window_) {
    window_->Close();
  }
}

bool DgbShellWindow::CanClose(CefRefPtr<CefWindow> /*window*/) {
  CEF_REQUIRE_UI_THREAD();
  closing_ = true;
  if (stop_stdin_) {
    stop_stdin_->store(true);
  }
  return true;
}

void DgbShellWindow::OnWindowDestroyed(CefRefPtr<CefWindow> /*window*/) {
  CEF_REQUIRE_UI_THREAD();
  if (stop_stdin_) {
    stop_stdin_->store(true);
  }
  if (g_active_shell == this) {
    g_active_shell = nullptr;
  }
  tabs_.clear();
  closing_tabs_.clear();
  contexts_.clear();
  chrome_view_ = nullptr;
  chrome_client_ = nullptr;
  sidebar_delegate_raw_ = nullptr;
  content_panel_ = nullptr;
  window_ = nullptr;
  CefQuitMessageLoop();
}

CefRefPtr<CefRequestContext> DgbShellWindow::get_or_create_context(
    const std::string& profile_dir) {
  CEF_REQUIRE_UI_THREAD();
  if (profile_dir.empty()) {
    return CefRequestContext::GetGlobalContext();
  }

  std::error_code ec;
  fs::create_directories(profile_dir, ec);
  std::string norm = fs::weakly_canonical(profile_dir, ec).string();
  if (norm.empty()) norm = profile_dir;

  auto it = contexts_.find(norm);
  if (it != contexts_.end() && it->second) {
    return it->second;
  }

  CefRequestContextSettings rc_settings;
  CefString(&rc_settings.cache_path).FromString(norm);
  rc_settings.persist_session_cookies = true;

  auto ctx = CefRequestContext::CreateContext(rc_settings, nullptr);
  if (!ctx) {
    ctx = CefRequestContext::GetGlobalContext();
  } else if (!current_proxy_url_.empty()) {
    apply_proxy_to_context(ctx, current_proxy_url_);
  }
  contexts_[norm] = ctx;
  return ctx;
}

void DgbShellWindow::apply_proxy_to_context(CefRefPtr<CefRequestContext> ctx,
                                            const std::string& proxy_url) {
  CEF_REQUIRE_UI_THREAD();
  if (!ctx) return;
  CefString err;
  if (proxy_url.empty()) {
    ctx->SetPreference("proxy", nullptr, err);
    return;
  }
  auto dict = CefDictionaryValue::Create();
  dict->SetString("mode", "fixed_servers");
  dict->SetString("server", proxy_url);
  dict->SetString("bypass_list", "127.0.0.1;localhost;::1");
  auto val = CefValue::Create();
  val->SetDictionary(dict);
  ctx->SetPreference("proxy", val, err);
}

void DgbShellWindow::apply_proxy(const std::string& proxy_url) {
  CEF_REQUIRE_UI_THREAD();
  if (proxy_url == current_proxy_url_) return;
  current_proxy_url_ = proxy_url;
  apply_proxy_to_context(CefRequestContext::GetGlobalContext(), proxy_url);
  for (auto& kv : contexts_) {
    apply_proxy_to_context(kv.second, proxy_url);
  }
  std::fprintf(stdout, "[DGB-CEF] Hot-updated shell proxy -> %s\n",
               proxy_url.empty() ? "(default/direct)" : proxy_url.c_str());
  std::fflush(stdout);
  emit_state_event();
}

ShellTab* DgbShellWindow::find_tab(const std::string& tab_id) {
  for (auto& t : tabs_) {
    if (t.tab_id == tab_id) return &t;
  }
  return nullptr;
}

ShellTab* DgbShellWindow::active_tab() {
  return find_tab(active_tab_id_);
}

void DgbShellWindow::open_tab(const std::string& tab_id,
                              const std::string& title,
                              const std::string& url,
                              const std::string& platform,
                              const std::string& profile_dir,
                              int width,
                              int height,
                              bool muted,
                              bool strip_shell) {
  CEF_REQUIRE_UI_THREAD();
  if (!content_panel_ || tab_id.empty() || url.empty()) return;

  if (auto* existing = find_tab(tab_id)) {
    activate_tab(existing->tab_id);
    return;
  }

  CefBrowserSettings settings;
  settings.webgl = STATE_ENABLED;
  settings.background_color = CefColorSetARGB(255, 11, 12, 16);

  CefRefPtr<DgbClient> client(new DgbClient(
      strip_shell, "", opts_.screenshots_dir, muted, false, width, height));
  client->set_shell_hosted(true);

  CefRefPtr<DgbShellWindow> self(this);
  ShellTabCallbacks cbs;
  cbs.on_title_change = [self, tab_id](const std::string& next_title) {
    if (auto* t = self->find_tab(tab_id)) {
      if (!next_title.empty()) {
        t->title = next_title;
        self->update_window_title();
        self->emit_state_event();
      }
    }
  };
  cbs.on_url_change = [self, tab_id](const std::string& next_url) {
    if (auto* t = self->find_tab(tab_id)) {
      t->url = next_url;
      self->emit_state_event();
    }
  };
  cbs.on_game_size_detected = [self, tab_id](int /*w*/, int /*h*/) {
    self->emit_state_event();
  };
  cbs.on_state_changed = [self]() { self->emit_state_event(); };
  cbs.on_toggle_fullscreen = [self]() { self->toggle_fullscreen(); };
  cbs.on_toggle_top = [self]() { self->toggle_always_on_top(); };
  cbs.on_toggle_sidebar = [self]() { self->toggle_sidebar(); };
  cbs.on_boss_key = [self]() { self->trigger_boss_key(); };
  cbs.on_snap_1x1 = [self](int w, int h) { self->snap_window_to_game_size(w, h); };
  cbs.on_screenshot_saved = [self, tab_id](const std::string& path) {
    self->emit_simple_event("screenshot", tab_id, path);
  };
  cbs.on_close_active_tab = [self, tab_id]() { self->close_tab(tab_id); };
  cbs.on_cycle_tab = [self](int delta) { self->cycle_tab(delta); };
  DgbClient* raw_client = client.get();
  cbs.on_before_close = [self, raw_client]() { self->on_client_before_close(raw_client); };
  client->set_shell_callbacks(std::move(cbs));

  auto ctx = get_or_create_context(profile_dir);
  auto view = CefBrowserView::CreateBrowserView(
      client, url, settings, nullptr, ctx, new ContentBrowserDelegate());

  content_panel_->AddChildView(view);

  ShellTab tab;
  tab.tab_id = tab_id;
  tab.title = title.empty() ? tab_id : title;
  tab.url = url;
  tab.platform = platform.empty() ? "dmm" : platform;
  tab.profile_dir = profile_dir;
  tab.is_library = false;
  tab.view = view;
  tab.client = client;
  tabs_.push_back(std::move(tab));

  activate_tab(tab_id);
}

void DgbShellWindow::activate_tab(const std::string& tab_id) {
  CEF_REQUIRE_UI_THREAD();
  if (!content_panel_) return;

  ShellTab* target = find_tab(tab_id);
  if (!target && !tabs_.empty()) {
    target = &tabs_.front();
  }
  if (!target) return;

  active_tab_id_ = target->tab_id;
  for (auto& t : tabs_) {
    if (t.view) {
      t.view->SetVisible(t.tab_id == active_tab_id_);
    }
  }
  content_panel_->Layout();
  if (target->view) {
    target->view->RequestFocus();
  }
  update_window_title();
  emit_state_event();
}

void DgbShellWindow::cycle_tab(int delta) {
  CEF_REQUIRE_UI_THREAD();
  if (tabs_.size() <= 1) return;
  size_t cur_idx = 0;
  for (size_t i = 0; i < tabs_.size(); ++i) {
    if (tabs_[i].tab_id == active_tab_id_) {
      cur_idx = i;
      break;
    }
  }
  const int n = static_cast<int>(tabs_.size());
  const int next_idx = (static_cast<int>(cur_idx) + delta % n + n) % n;
  activate_tab(tabs_[static_cast<size_t>(next_idx)].tab_id);
}

void DgbShellWindow::close_tab(const std::string& tab_id) {
  CEF_REQUIRE_UI_THREAD();
  if (tab_id == "library") return;  // Library tab is pinned

  auto it = std::find_if(tabs_.begin(), tabs_.end(),
                         [&](const ShellTab& t) { return t.tab_id == tab_id; });
  if (it == tabs_.end()) return;

  const std::string closed_profile = it->profile_dir;
  CefRefPtr<CefBrowserView> view = it->view;
  CefRefPtr<DgbClient> client = it->client;

  const bool was_active = (active_tab_id_ == tab_id);
  tabs_.erase(it);

  // Immediately hide the closing view & switch tabs so UI feels instant,
  // while keeping CefBrowserView alive in closing_tabs_ until OnBeforeClose()
  // finishes tearing down WebContents (prevents Chromium Views SIGTRAP crash!).
  if (view) {
    view->SetVisible(false);
  }
  const bool has_browser = (client && client->primary_browser() != nullptr);
  if (has_browser) {
    closing_tabs_.push_back(ClosingTab{view, client});
    client->CloseAllBrowsers(true);
  } else if (content_panel_ && view) {
    content_panel_->RemoveChildView(view);
  }

  emit_simple_event("tab_closed", tab_id, closed_profile);

  if (was_active) {
    const std::string next_id =
        tabs_.size() > 1 ? tabs_.back().tab_id : std::string("library");
    activate_tab(next_id);
  } else {
    emit_state_event();
  }
}

void DgbShellWindow::handle_tab_action(const std::string& tab_id,
                                       const std::string& action) {
  CEF_REQUIRE_UI_THREAD();
  if (action == "toggle_fullscreen") {
    toggle_fullscreen();
    return;
  }
  if (action == "toggle_top") {
    toggle_always_on_top();
    return;
  }
  if (action == "toggle_sidebar") {
    toggle_sidebar();
    return;
  }
  if (action == "boss_key") {
    trigger_boss_key();
    return;
  }

  ShellTab* t = tab_id.empty() ? active_tab() : find_tab(tab_id);
  if (!t || !t->client) return;

  if (action == "back") {
    t->client->action_back();
  } else if (action == "reload") {
    t->client->action_reload();
  } else if (action == "extract_source") {
    t->client->action_extract_source();
  } else if (action == "toggle_strip") {
    t->client->action_toggle_strip();
  } else if (action == "toggle_fit") {
    t->client->action_toggle_fit();
  } else if (action == "snap_1x1") {
    t->client->action_snap_1x1();
  } else if (action == "toggle_mute") {
    t->client->action_toggle_mute();
  } else if (action == "screenshot") {
    t->client->action_screenshot();
  }
  emit_state_event();
}

void DgbShellWindow::toggle_fullscreen() {
  CEF_REQUIRE_UI_THREAD();
  if (!window_) return;
  fullscreen_ = !fullscreen_;
  if (chrome_view_) {
    chrome_view_->SetVisible(!fullscreen_);
  }
  window_->SetFullscreen(fullscreen_);
  window_->Layout();
  emit_state_event();
}

void DgbShellWindow::toggle_always_on_top() {
  CEF_REQUIRE_UI_THREAD();
  if (!window_) return;
  always_on_top_ = !always_on_top_;
  window_->SetAlwaysOnTop(always_on_top_);
  emit_state_event();
}

void DgbShellWindow::toggle_sidebar() {
  CEF_REQUIRE_UI_THREAD();
  if (!window_ || !chrome_view_ || !sidebar_delegate_raw_) return;
  sidebar_collapsed_ = !sidebar_collapsed_;
  const int next_w = sidebar_collapsed_ ? kSidebarCollapsedWidth : kSidebarExpandedWidth;
  static_cast<FixedWidthBrowserDelegate*>(sidebar_delegate_raw_)->set_width(next_w);
  chrome_view_->InvalidateLayout();
  window_->Layout();
  emit_state_event();
}

void DgbShellWindow::trigger_boss_key() {
  CEF_REQUIRE_UI_THREAD();
  for (auto& t : tabs_) {
    if (!t.is_library && t.client) {
      t.client->set_muted(true);
    }
  }
  if (window_) {
    window_->Minimize();
  }
  emit_state_event();
}

void DgbShellWindow::snap_window_to_game_size(int w, int h) {
  CEF_REQUIRE_UI_THREAD();
  if (!window_ || w <= 0 || h <= 0) return;

  if (fullscreen_) {
    fullscreen_ = false;
    if (chrome_view_) chrome_view_->SetVisible(true);
    window_->SetFullscreen(false);
  }
  if (window_->IsMaximized()) {
    window_->Restore();
  }

  const int rail_w = sidebar_collapsed_ ? kSidebarCollapsedWidth : kSidebarExpandedWidth;
  int target_w = w + rail_w;
  int target_h = h;
  if (auto display = window_->GetDisplay()) {
    const CefRect work = display->GetWorkArea();
    if (work.width > 0 && target_w > work.width) target_w = work.width;
    if (work.height > 0 && target_h > work.height) target_h = work.height;
  }
  window_->SetSize(CefSize(target_w, target_h));
  window_->Layout();
  emit_state_event();
}

void DgbShellWindow::update_window_title() {
  if (!window_) return;
  if (auto* t = active_tab()) {
    if (t->is_library) {
      window_->SetTitle("DMMGameBrowser — 游戏库");
    } else {
      window_->SetTitle(t->title + " — DMMGameBrowser");
    }
  }
}

void DgbShellWindow::emit_state_event() {
  CEF_REQUIRE_UI_THREAD();
  std::string json = "{\"event\":\"state\",\"activeTabId\":\"";
  json += json_escape(active_tab_id_);
  json += "\",\"fullscreen\":";
  json += (fullscreen_ ? "true" : "false");
  json += ",\"alwaysOnTop\":";
  json += (always_on_top_ ? "true" : "false");
  json += ",\"sidebarCollapsed\":";
  json += (sidebar_collapsed_ ? "true" : "false");
  json += ",\"proxyUrl\":\"";
  json += json_escape(current_proxy_url_);
  json += "\",\"tabs\":[";

  for (size_t i = 0; i < tabs_.size(); ++i) {
    const auto& t = tabs_[i];
    if (i > 0) json += ",";
    json += "{\"tabId\":\"";
    json += json_escape(t.tab_id);
    json += "\",\"title\":\"";
    json += json_escape(t.title);
    json += "\",\"url\":\"";
    json += json_escape(t.url);
    json += "\",\"platform\":\"";
    json += json_escape(t.platform);
    json += "\",\"isLibrary\":";
    json += (t.is_library ? "true" : "false");
    json += ",\"muted\":";
    json += (t.client && t.client->is_muted() ? "true" : "false");
    json += ",\"stripShell\":";
    json += (t.client && t.client->is_strip_active() ? "true" : "false");
    json += ",\"fillMode\":";
    json += (t.client && t.client->is_fill_mode() ? "true" : "false");
    json += ",\"detectedW\":";
    json += std::to_string(t.client ? t.client->detected_width() : 0);
    json += ",\"detectedH\":";
    json += std::to_string(t.client ? t.client->detected_height() : 0);
    json += ",\"blockedCount\":";
    json += std::to_string(t.client ? t.client->blocked_request_count() : 0);
    json += "}";
  }
  json += "]}";

  std::fprintf(stdout, "[DGB-SHELL] %s\n", json.c_str());
  std::fflush(stdout);
}

void DgbShellWindow::emit_simple_event(const std::string& event_name,
                                       const std::string& tab_id,
                                       const std::string& detail) {
  std::string json = "{\"event\":\"";
  json += json_escape(event_name);
  json += "\",\"tabId\":\"";
  json += json_escape(tab_id);
  json += "\",\"detail\":\"";
  json += json_escape(detail);
  json += "\"}";
  std::fprintf(stdout, "[DGB-SHELL] %s\n", json.c_str());
  std::fflush(stdout);
}

void DgbShellWindow::handle_stdin_command_line(const std::string& line) {
  CEF_REQUIRE_UI_THREAD();
  if (closing_ || !window_) return;

  auto msg = parse_flat_json(line);
  const std::string cmd = get_str_map(msg, "cmd");
  if (cmd == "open_tab") {
    open_tab(
        get_str_map(msg, "tabId"),
        get_str_map(msg, "title"),
        get_str_map(msg, "url"),
        get_str_map(msg, "platform", "dmm"),
        get_str_map(msg, "profileDir"),
        parse_int_map(msg, "width", 1200),
        parse_int_map(msg, "height", 720),
        parse_bool_map(msg, "muted", false),
        parse_bool_map(msg, "stripShell", true));
  } else if (cmd == "activate_tab") {
    activate_tab(get_str_map(msg, "tabId", "library"));
  } else if (cmd == "close_tab") {
    close_tab(get_str_map(msg, "tabId"));
  } else if (cmd == "tab_action") {
    handle_tab_action(get_str_map(msg, "tabId"), get_str_map(msg, "action"));
  } else if (cmd == "toggle_sidebar") {
    toggle_sidebar();
  } else if (cmd == "set_proxy") {
    apply_proxy(get_str_map(msg, "proxyUrl"));
  } else if (cmd == "quit") {
    request_shutdown();
  }
}

void DgbShellWindow::start_stdin_reader() {
  // Capture ONLY the shared atomic stop flag (NOT a strong CefRefPtr<DgbShellWindow>!)
  // so a detached thread blocked in std::getline can NEVER leak DgbShellWindow past CefShutdown().
  auto stop_flag = stop_stdin_;
  std::thread([stop_flag]() {
    std::string line;
    while (!stop_flag->load() && std::getline(std::cin, line)) {
      if (line.empty()) continue;
      CefPostTask(TID_UI, new ClosureTask([stop_flag, line]() {
        if (!stop_flag->load() && g_active_shell) {
          g_active_shell->handle_stdin_command_line(line);
        }
      }));
    }
    // Parent closed stdin -> exit cleanly if not already closing
    if (!stop_flag->load()) {
      CefPostTask(TID_UI, new ClosureTask([stop_flag]() {
        if (!stop_flag->load() && g_active_shell) {
          g_active_shell->request_shutdown();
        }
      }));
    }
  }).detach();
}

}  // namespace dgb::cef
