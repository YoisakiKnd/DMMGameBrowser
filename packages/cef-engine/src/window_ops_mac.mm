#import <Cocoa/Cocoa.h>

#include "window_ops.hpp"

namespace dgb::cef {

void set_window_always_on_top(CefWindowHandle handle, bool on_top) {
  if (!handle) return;
  NSView* view = (__bridge NSView*)handle;
  NSWindow* win = [view window];
  if (!win) return;
  [win setLevel:(on_top ? NSFloatingWindowLevel : NSNormalWindowLevel)];
}

void hide_window_boss_key(CefWindowHandle /*handle*/) {
  [NSApp hide:nil];
}

void resize_window_client_area(CefWindowHandle handle,
                               int client_width,
                               int client_height) {
  if (!handle || client_width <= 0 || client_height <= 0) return;
  NSView* view = (__bridge NSView*)handle;
  NSWindow* win = [view window];
  if (!win) return;
  [win setContentSize:NSMakeSize(client_width, client_height)];
}

void toggle_window_fullscreen(CefWindowHandle handle) {
  if (!handle) return;
  NSView* view = (__bridge NSView*)handle;
  NSWindow* win = [view window];
  if (!win) return;
  [win toggleFullScreen:nil];
}

}  // namespace dgb::cef
