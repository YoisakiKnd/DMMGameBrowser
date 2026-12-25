#pragma once

#include "include/cef_browser.h"

namespace dgb::cef {

/** Toggles floating always-on-top window level on the host OS. */
void set_window_always_on_top(CefWindowHandle handle, bool on_top);

/** Immediately hides or minimizes the game window (Boss Key). */
void hide_window_boss_key(CefWindowHandle handle);

}  // namespace dgb::cef
