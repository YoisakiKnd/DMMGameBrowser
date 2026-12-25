#import <Cocoa/Cocoa.h>

#include <cstdio>

#include "dgb_app.hpp"
#include "shell_window.hpp"
#include "include/cef_app.h"
#include "include/cef_application_mac.h"
#include "include/wrapper/cef_library_loader.h"

@interface DgbApplication : NSApplication <CefAppProtocol> {
 @private
  BOOL handlingSendEvent_;
}
@end

@implementation DgbApplication

- (BOOL)isHandlingSendEvent {
  return handlingSendEvent_;
}

- (void)setHandlingSendEvent:(BOOL)handlingSendEvent {
  handlingSendEvent_ = handlingSendEvent;
}

- (void)sendEvent:(NSEvent*)event {
  CefScopedSendingEvent sendingEventScoper;
  [super sendEvent:event];
}

- (void)terminate:(id)sender {
  // Close active CEF shell window cleanly so all browsers tear down before CefShutdown(),
  // avoiding Chromium SIGTRAP crash reports on Cmd+Q!
  dgb::cef::DgbShellWindow::RequestCloseActive();
}

@end

@interface DgbAppDelegate : NSObject <NSApplicationDelegate>
@end

@implementation DgbAppDelegate

- (void)createMinimalMenu {
  NSMenu* mainMenu = [[NSMenu alloc] initWithTitle:@"MainMenu"];

  // App menu (Cmd+Q)
  NSMenuItem* appMenuItem = [[NSMenuItem alloc] init];
  [mainMenu addItem:appMenuItem];
  NSMenu* appMenu = [[NSMenu alloc] initWithTitle:@"DMMGameBrowser"];
  [appMenu addItemWithTitle:@"Quit DMMGameBrowser"
                     action:@selector(terminate:)
              keyEquivalent:@"q"];
  [appMenuItem setSubmenu:appMenu];

  // Edit menu (Cmd+C/V/X/A for login forms)
  NSMenuItem* editMenuItem = [[NSMenuItem alloc] init];
  [mainMenu addItem:editMenuItem];
  NSMenu* editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
  [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
  [editMenuItem setSubmenu:editMenu];

  // Window menu (Cmd+W is handled by DgbClient to close the active game tab, not the whole app)
  NSMenuItem* winMenuItem = [[NSMenuItem alloc] init];
  [mainMenu addItem:winMenuItem];
  NSMenu* winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
  [winMenu addItemWithTitle:@"Minimize"
                     action:@selector(performMiniaturize:)
              keyEquivalent:@""];
  [winMenuItem setSubmenu:winMenu];

  [NSApp setMainMenu:mainMenu];
}

- (void)applicationDidFinishLaunching:(NSNotification*)notification {
  [self createMinimalMenu];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)sender {
  return NSTerminateNow;
}

@end

int main(int argc, char* argv[]) {
  CefScopedLibraryLoader library_loader;
  if (!library_loader.LoadInMain()) {
    std::fprintf(stderr, "[DGB-CEF] Failed to load Chromium Embedded Framework\n");
    return 1;
  }

  @autoreleasepool {
    CefMainArgs main_args(argc, argv);
    auto opts = dgb::cef::parse_launch_options(argc, argv);

    [DgbApplication sharedApplication];
    DgbAppDelegate* delegate = [[DgbAppDelegate alloc] init];
    [NSApp setDelegate:delegate];
    [NSApp setActivationPolicy:opts.cookie_only
                                   ? NSApplicationActivationPolicyProhibited
                                   : NSApplicationActivationPolicyRegular];

    CefRefPtr<dgb::cef::DgbApp> app(new dgb::cef::DgbApp(opts));

    CefSettings settings;
    settings.no_sandbox = true;
    settings.log_severity = LOGSEVERITY_ERROR;
    NSString* bundle_path = [[NSBundle mainBundle] bundlePath];
    if (bundle_path.length > 0) {
      NSString* helper_path = [bundle_path
          stringByAppendingPathComponent:
              @"Contents/Frameworks/DMMGameBrowser Helper.app/Contents/MacOS/DMMGameBrowser Helper"];
      if ([[NSFileManager defaultManager] fileExistsAtPath:helper_path]) {
        CefString(&settings.browser_subprocess_path).FromString(helper_path.UTF8String);
      }
    }
    const std::string root_cache =
        !opts.root_cache_dir.empty() ? opts.root_cache_dir : opts.profile_dir;
    if (!root_cache.empty()) {
      CefString(&settings.root_cache_path).FromString(root_cache);
    }

    if (!CefInitialize(main_args, settings, app.get(), nullptr)) {
      std::fprintf(stderr, "[DGB-CEF] CefInitialize failed\n");
      return 1;
    }

    if (!opts.cookie_only) {
      [NSApp activateIgnoringOtherApps:YES];
    }
    CefRunMessageLoop();
    CefShutdown();
  }

  return 0;
}
