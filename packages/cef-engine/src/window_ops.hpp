#pragma once

#include "include/cef_browser.h"

namespace dgb::cef {

/** Toggles floating always-on-top window level on the host OS. */
void set_window_always_on_top(CefWindowHandle handle, bool on_top);

/** Immediately hides or minimizes the game window (Boss Key). */
void hide_window_boss_key(CefWindowHandle handle);

/**
 * Resizes the top-level window so its inner client (content) area matches
 * client_width x client_height exactly (accounting for OS titlebar & borders).
 */
void resize_window_client_area(CefWindowHandle handle,
                               int client_width,
                               int client_height);

/** Toggles native OS fullscreen mode (F11). */
void toggle_window_fullscreen(CefWindowHandle handle);

}  // namespace dgb::cef
