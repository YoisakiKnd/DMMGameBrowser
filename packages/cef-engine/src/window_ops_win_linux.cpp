#include "window_ops.hpp"

#if defined(OS_WIN)
#include <windows.h>
#endif

namespace dgb::cef {

void set_window_always_on_top(CefWindowHandle handle, bool on_top) {
#if defined(OS_WIN)
  if (!handle) return;
  SetWindowPos(handle, on_top ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
#else
  (void)handle;
  (void)on_top;
#endif
}

void hide_window_boss_key(CefWindowHandle handle) {
#if defined(OS_WIN)
  if (!handle) return;
  ShowWindow(handle, SW_MINIMIZE);
#else
  (void)handle;
#endif
}

}  // namespace dgb::cef
