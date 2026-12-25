import { describe, expect, test } from "bun:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { encryptSyncPayload, type CookieItem, type SyncPayload, DEFAULT_MEMORY_PROFILE } from "@dgb/shared-ts";
import { buildMobileBootstrapScript, type MobileCookieBridge } from "./native/MobileWebViewBridge";
import { MemoryKeyValueStorage, MobileStore } from "./storage/mobileStore";
import { MobileSyncService } from "./sync/mobileSync";

class MockMobileCookieBridge implements MobileCookieBridge {
  public cookies: CookieItem[] = [];
  async exportAllowlistedCookies(): Promise<CookieItem[]> {
    return [...this.cookies];
  }
  async importAllowlistedCookies(incoming: CookieItem[]): Promise<number> {
    this.cookies = [...incoming];
    return incoming.length;
  }
}

describe("@dgb/mobile React Native core & desktop interop sync", () => {
  test("generates mobile WebView bootstrap script with shell-strip CSS and iframe scaler", () => {
    const script = buildMobileBootstrapScript({
      id: "g1",
      title: "Demo",
      platform: "fanza",
      playUrl: "https://pc-play.games.dmm.co.jp/play/demo/",
      customCss: "#extra-ad { display: none !important; }",
      updatedAt: Date.now(),
    });
    expect(script).toContain("__dgb_mobile_strip_css__");
    expect(script).toContain("#extra-ad");
    expect(script).toContain("__DGB_SHELL_STRIPPED__");
  });

  test("decrypts desktop-encrypted SyncPayload and syncs bidirectionally over WebDAV", async () => {
    // Mock in-memory WebDAV server
    let remoteBody: string | null = null;
    const davServer = http.createServer((req, res) => {
      if (req.method === "PUT") {
        let data = "";
        req.on("data", (c) => (data += c.toString()));
        req.on("end", () => {
          remoteBody = data;
          res.writeHead(204);
          res.end();
        });
      } else if (req.method === "GET") {
        if (!remoteBody) {
          res.writeHead(404);
          res.end();
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(remoteBody);
        }
      } else {
        res.writeHead(405);
        res.end();
      }
    });

    await new Promise<void>((r) => davServer.listen(0, "127.0.0.1", () => r()));
    const davPort = (davServer.address() as AddressInfo).port;
    const davUrl = `http://127.0.0.1:${davPort}/dgb/sync.enc.json`;

    try {
      const passphrase = "shared-cross-device-passphrase";

      // Simulate Desktop pushing an encrypted SyncPayload to WebDAV
      const desktopPayload: SyncPayload = {
        schemaVersion: 1,
        updatedAt: Date.now(),
        deviceId: "MacBook-Desktop",
        games: [
          {
            id: "desktop-game-1",
            title: "Synced From Desktop",
            platform: "fanza",
            playUrl: "https://pc-play.games.dmm.co.jp/play/synced/",
            updatedAt: Date.now(),
          },
        ],
        cookies: [
          {
            name: "login_session_id",
            value: "desktop-to-mobile-token-777",
            domain: ".dmm.co.jp",
            path: "/",
            expiresUnix: 1900000000,
            secure: true,
            httpOnly: true,
            sameSite: "None",
            updatedAt: Date.now(),
          },
        ],
        memoryProfile: DEFAULT_MEMORY_PROFILE,
      };
      const desktopEnv = await encryptSyncPayload(desktopPayload, passphrase);
      remoteBody = JSON.stringify(desktopEnv);

      // Mobile pulls from WebDAV, merges game list, and injects cookies into native WKWebView/GeckoView bridge
      const store = new MobileStore(new MemoryKeyValueStorage());
      const state = await store.load();
      state.sync.webdavUrl = davUrl;
      state.sync.webdavUsername = "u";
      state.sync.webdavPassword = "p";
      state.sync.passphrase = passphrase;
      state.sync.deviceName = "iPhone-16";
      await store.save(state);

      const cookieBridge = new MockMobileCookieBridge();
      const sync = new MobileSyncService(store, cookieBridge);

      const pullRes = await sync.pullFromWebDav();
      expect(pullRes.fromDevice).toBe("MacBook-Desktop");
      expect(pullRes.cookiesImported).toBe(1);
      expect(cookieBridge.cookies[0]?.value).toBe("desktop-to-mobile-token-777");

      const updated = await store.load();
      expect(updated.games.some((g) => g.id === "desktop-game-1")).toBe(true);

      // Mobile pushes updated state back to WebDAV
      const pushRes = await sync.pushToWebDav();
      expect(pushRes.cookiesCount).toBe(1);
      expect(remoteBody).toContain("AES-256-GCM");
      expect(remoteBody?.includes("desktop-to-mobile-token-777")).toBe(false);
    } finally {
      await new Promise<void>((r) => davServer.close(() => r()));
    }
  });
});
