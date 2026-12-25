#include "window_ops.hpp"

#if defined(OS_WIN)
#include <windows.h>
#include <unordered_map>
#endif

namespace dgb::cef {

#if defined(OS_WIN)
namespace {

struct SavedWindowPlacement {
  DWORD style = 0;
  DWORD ex_style = 0;
  WINDOWPLACEMENT placement{};
  bool is_fullscreen = false;
};

std::unordered_map<HWND, SavedWindowPlacement>& saved_placements() {
  static std::unordered_map<HWND, SavedWindowPlacement> map;
  return map;
}

HWND resolve_root_window(CefWindowHandle handle) {
  if (!handle) return nullptr;
  HWND root = GetAncestor(handle, GA_ROOT);
  return root ? root : handle;
}

}  // namespace
#endif

void set_window_always_on_top(CefWindowHandle handle, bool on_top) {
#if defined(OS_WIN)
  HWND root = resolve_root_window(handle);
  if (!root) return;
  SetWindowPos(root, on_top ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
#else
  (void)handle;
  (void)on_top;
#endif
}

void hide_window_boss_key(CefWindowHandle handle) {
#if defined(OS_WIN)
  HWND root = resolve_root_window(handle);
  if (!root) return;
  ShowWindow(root, SW_MINIMIZE);
#else
  (void)handle;
#endif
}

void resize_window_client_area(CefWindowHandle handle,
                               int client_width,
                               int client_height) {
#if defined(OS_WIN)
  HWND root = resolve_root_window(handle);
  if (!root || client_width <= 0 || client_height <= 0) return;

  // Account for DPI scaling so CSS logical pixels (e.g. 1200x720) fit 1:1 on high-DPI displays
  UINT dpi = 96;
  using GetDpiForWindowFn = UINT(WINAPI*)(HWND);
  using AdjustWindowRectExForDpiFn = BOOL(WINAPI*)(LPRECT, DWORD, BOOL, DWORD, UINT);
  HMODULE user32 = GetModuleHandleW(L"user32.dll");
  AdjustWindowRectExForDpiFn adjust_for_dpi = nullptr;
  if (user32) {
    auto get_dpi = reinterpret_cast<GetDpiForWindowFn>(
        GetProcAddress(user32, "GetDpiForWindow"));
    if (get_dpi) {
      UINT d = get_dpi(root);
      if (d >= 96) dpi = d;
    }
    adjust_for_dpi = reinterpret_cast<AdjustWindowRectExForDpiFn>(
        GetProcAddress(user32, "AdjustWindowRectExForDpi"));
  }

  const int phys_w = MulDiv(client_width, static_cast<int>(dpi), 96);
  const int phys_h = MulDiv(client_height, static_cast<int>(dpi), 96);

  DWORD style = static_cast<DWORD>(GetWindowLongPtrW(root, GWL_STYLE));
  DWORD ex_style = static_cast<DWORD>(GetWindowLongPtrW(root, GWL_EXSTYLE));
  RECT rc{0, 0, phys_w, phys_h};
  if (adjust_for_dpi) {
    adjust_for_dpi(&rc, style, FALSE, ex_style, dpi);
  } else {
    AdjustWindowRectEx(&rc, style, FALSE, ex_style);
  }

  // Clamp to current monitor work area so window never overflows off-screen
  HMONITOR mon = MonitorFromWindow(root, MONITOR_DEFAULTTONEAREST);
  MONITORINFO mi{};
  mi.cbSize = sizeof(mi);
  int target_w = rc.right - rc.left;
  int target_h = rc.bottom - rc.top;
  if (GetMonitorInfoW(mon, &mi)) {
    const int max_w = mi.rcWork.right - mi.rcWork.left;
    const int max_h = mi.rcWork.bottom - mi.rcWork.top;
    if (target_w > max_w) target_w = max_w;
    if (target_h > max_h) target_h = max_h;
  }

  if (IsZoomed(root)) {
    ShowWindow(root, SW_RESTORE);
  }

  SetWindowPos(root, nullptr, 0, 0, target_w, target_h,
               SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
#else
  (void)handle;
  (void)client_width;
  (void)client_height;
#endif
}

void toggle_window_fullscreen(CefWindowHandle handle) {
#if defined(OS_WIN)
  HWND root = resolve_root_window(handle);
  if (!root) return;
  auto& state = saved_placements()[root];
  if (!state.is_fullscreen) {
    state.style = static_cast<DWORD>(GetWindowLongPtrW(root, GWL_STYLE));
    state.ex_style = static_cast<DWORD>(GetWindowLongPtrW(root, GWL_EXSTYLE));
    state.placement.length = sizeof(WINDOWPLACEMENT);
    GetWindowPlacement(root, &state.placement);
    state.is_fullscreen = true;

    HMONITOR mon = MonitorFromWindow(root, MONITOR_DEFAULTTONEAREST);
    MONITORINFO mi{};
    mi.cbSize = sizeof(mi);
    if (GetMonitorInfoW(mon, &mi)) {
      SetWindowLongPtrW(
          root, GWL_STYLE,
          state.style & ~(WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX |
                          WS_MAXIMIZEBOX | WS_SYSMENU | WS_MAXIMIZE));
      SetWindowLongPtrW(
          root, GWL_EXSTYLE,
          state.ex_style & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE |
                             WS_EX_CLIENTEDGE | WS_EX_STATICEDGE));
      SetWindowPos(root, HWND_TOP, mi.rcMonitor.left, mi.rcMonitor.top,
                   mi.rcMonitor.right - mi.rcMonitor.left,
                   mi.rcMonitor.bottom - mi.rcMonitor.top,
                   SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    }
  } else {
    state.is_fullscreen = false;
    SetWindowLongPtrW(root, GWL_STYLE, state.style);
    SetWindowLongPtrW(root, GWL_EXSTYLE, state.ex_style);
    SetWindowPlacement(root, &state.placement);
    SetWindowPos(root, nullptr, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER |
                     SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
  }
#else
  (void)handle;
#endif
}

}  // namespace dgb::cef
