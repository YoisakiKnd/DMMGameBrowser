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

}  // namespace dgb::cef
