import {
  buildDmmShellStripCss,
  buildDmmShellStripJs,
  type CookieItem,
  type GameEntry,
} from "@dgb/shared-ts";

/**
 * Platform-unified cookie & WebView bridge implemented natively by:
 * - iOS:     ios/DgbBrowserModule.swift (WKWebView + WKHTTPCookieStore + NWProxyConfig)
 * - Android: android/DgbGeckoBridge.kt  (GeckoView isolated runtime + cookie store)
 */
export interface MobileCookieBridge {
  exportAllowlistedCookies(): Promise<CookieItem[]>;
  importAllowlistedCookies(cookies: CookieItem[]): Promise<number>;
}

export interface MobileGameSessionParams {
  url: string;
  userAgent: string;
  proxyUrl?: string;
  injectedScript: string;
}

/**
 * Builds the single injected bootstrap script for iOS WKUserScript / Android GeckoView
 * that applies DMM/FANZA shell-stripping CSS + responsive iframe centering.
 */
export function buildMobileBootstrapScript(game: GameEntry): string {
  const css = buildDmmShellStripCss(game.customCss ?? "");
  const js = buildDmmShellStripJs();
  return `
(() => {
  const styleId = '__dgb_mobile_strip_css__';
  if (!document.getElementById(styleId)) {
    const s = document.createElement('style');
    s.id = styleId;
    s.textContent = ${JSON.stringify(css)};
    (document.head || document.documentElement).appendChild(s);
  }
  ${js}
})();
`.trim();
}
