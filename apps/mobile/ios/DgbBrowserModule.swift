// iOS Native Module: WKWebView + WKHTTPCookieStore + iOS 17+ NWProxyConfig
// Bridges allowlisted DMM/FANZA cookies and shell-stripping scripts to React Native.

import Foundation
import WebKit
import Network

@objc(DgbBrowserModule)
class DgbBrowserModule: NSObject {

  private static let allowlistSuffixes = ["dmm.com", "dmm.co.jp"]
  private static let excludedSubdomains = [
    "ad.dmm.com", "ad.dmm.co.jp", "log.dmm.com", "log.dmm.co.jp"
  ]

  private static func isSyncableDomain(_ rawDomain: String) -> Bool {
    let host = rawDomain
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
      .trimmingCharacters(in: CharacterSet(charactersIn: "."))
    guard !host.isEmpty else { return false }

    for excluded in excludedSubdomains {
      if host == excluded || host.hasSuffix("." + excluded) {
        return false
      }
    }
    return allowlistSuffixes.contains { host == $0 || host.hasSuffix("." + $0) }
  }

  /// Exports all allowlisted DMM/FANZA cookies (including HttpOnly) from WKHTTPCookieStore.
  @objc
  func exportAllowlistedCookies(
    _ resolve: @escaping ([Any]) -> Void,
    reject: @escaping (String, String, Error?) -> Void
  ) {
    DispatchQueue.main.async {
      let store = WKWebsiteDataStore.default().httpCookieStore
      store.getAllCookies { cookies in
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        var result: [[String: Any]] = []
        for c in cookies {
          guard Self.isSyncableDomain(c.domain) else { continue }
          let expiresUnix = c.expiresDate.map { Int64($0.timeIntervalSince1970) } ?? 0
          result.append([
            "name": c.name,
            "value": c.value,
            "domain": c.domain,
            "path": c.path,
            "expiresUnix": expiresUnix,
            "secure": c.isSecure,
            "httpOnly": c.isHTTPOnly,
            "sameSite": "None",
            "updatedAt": nowMs
          ])
        }
        resolve(result)
      }
    }
  }

  /// Imports decrypted allowlisted cookies from cross-device sync into WKHTTPCookieStore.
  @objc
  func importAllowlistedCookies(
    _ items: [[String: Any]],
    resolve: @escaping (NSNumber) -> Void,
    reject: @escaping (String, String, Error?) -> Void
  ) {
    DispatchQueue.main.async {
      let store = WKWebsiteDataStore.default().httpCookieStore
      let group = DispatchGroup()
      var imported = 0

      for item in items {
        guard
          let name = item["name"] as? String,
          let value = item["value"] as? String,
          let domain = item["domain"] as? String,
          Self.isSyncableDomain(domain)
        else { continue }

        var props: [HTTPCookiePropertyKey: Any] = [
          .name: name,
          .value: value,
          .domain: domain,
          .path: (item["path"] as? String) ?? "/"
        ]
        if (item["secure"] as? Bool) == true {
          props[.secure] = "TRUE"
        }
        if let exp = item["expiresUnix"] as? Double, exp > 0 {
          props[.expires] = Date(timeIntervalSince1970: exp)
        }

        if let cookie = HTTPCookie(properties: props) {
          group.enter()
          store.setCookie(cookie) {
            imported += 1
            group.leave()
          }
        }
      }

      group.notify(queue: .main) {
        resolve(NSNumber(value: imported))
      }
    }
  }

  /// Configures per-WebView HTTP/SOCKS5 proxy on iOS 17+ without altering system VPN/proxy.
  @available(iOS 17.0, *)
  static func applyProxy(urlString: String, to dataStore: WKWebsiteDataStore) {
    guard let url = URL(string: urlString),
          let host = url.host,
          let portValue = url.port,
          let nwPort = NWEndpoint.Port(rawValue: UInt16(portValue))
    else { return }

    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: nwPort)
    let config: ProxyConfiguration
    if url.scheme?.lowercased().hasPrefix("socks") == true {
      config = ProxyConfiguration(socksv5Proxy: endpoint)
    } else {
      config = ProxyConfiguration(httpCONNECTProxy: endpoint)
    }
    dataStore.proxyConfigurations = [config]
  }
}
