/**
 * TypeScript contract for the React Native C++ TurboModule / JSI binding
 * backed directly by packages/core-cpp (dgb_core_static).
 */
export interface DgbNativeCoreSpec {
  version(): string;
  shouldBlockUrl(url: string): boolean;
  addBlockDomain(domain: string): boolean;
  isSyncableCookieDomain(domain: string): boolean;
  getProfileDirSize(profilePath: string): number;
  clearHttpCache(profilePath: string): number;
}

/**
 * Platform-specific WebView engine contract:
 * - iOS / iPadOS: WKWebView + WKHTTPCookieStore + NWProxyConfig (iOS 17+)
 * - Android: Self-packaged GeckoView (isolated profile + custom content blocker)
 */
export interface MobileGameWebViewConfig {
  playUrl: string;
  userAgent: string;
  injectCss: string;
  injectJs: string;
  profileDir: string;
  proxyUrl?: string;
}
