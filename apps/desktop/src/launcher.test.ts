import { describe, expect, test } from "bun:test";
import http from "node:http";
import net from "node:net";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NativeCore } from "./ffi/core";
import { DmmSplitProxy } from "./proxy/split-proxy";
import { DesktopLauncherServer, type LauncherStateResponse } from "./server/launcher-server";
import { DesktopStore } from "./store/db";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("SQLite DesktopStore", () => {
  test("seeds default portals and persists games & isolated settings", () => {
    const dir = join(tmpdir(), `dgb-store-${Date.now()}`);
    const store = new DesktopStore(join(dir, "dgb.sqlite"), dir);
    try {
      const seeded = store.listGames();
      expect(seeded.length).toBeGreaterThanOrEqual(2);

      const added = store.upsertGame({
        title: "KanColle",
        playUrl: "https://pc-play.games.dmm.com/play/kancolle/",
        viewport: { width: 1200, height: 720 },
        profileId: "kancolle-isolated",
      });
      expect(added.platform).toBe("dmm");
      expect(store.getGame(added.id)?.title).toBe("KanColle");

      const customRoot = join(dir, "untouched-disk", "profiles");
      const updatedSettings = store.saveSettings({
        profilesRootDir: customRoot,
        proxy: {
          enabled: true,
          upstreamUrl: "socks5://127.0.0.1:1080",
          listenPort: 17891,
          dmmOnly: true,
          extraProxyDomains: ["game-cdn.jp"],
          blockAdsInProxy: true,
        },
      });
      expect(updatedSettings.profilesRootDir).toBe(customRoot);
      expect(store.resolveProfilePath("kancolle-isolated")).toBe(
        resolve(customRoot, "kancolle-isolated")
      );
      expect(store.deleteGame(added.id)).toBe(true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Built-in DMM/FANZA Split Proxy + C++ AdBlocker", () => {
  test("routes DMM/FANZA domains to upstream, bypasses others, and blocks ads via C++", async () => {
    const core = new NativeCore();

    // 1. Mock upstream HTTP CONNECT proxy that echoes back a greeting over the tunnel
    let upstreamConnectTarget = "";
    const mockUpstream = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("upstream-ok");
    });
    mockUpstream.on("connect", (req, clientSocket) => {
      upstreamConnectTarget = req.url ?? "";
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      clientSocket.on("data", (chunk) => {
        clientSocket.write(`TUNNEL_ECHO:${chunk.toString()}`);
        clientSocket.end();
      });
    });
    await new Promise<void>((r) => mockUpstream.listen(0, "127.0.0.1", () => r()));
    const upstreamPort = (mockUpstream.address() as net.AddressInfo).port;

    // 2. Mock direct HTTP target server on loopback
    const mockTarget = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("DIRECT_OK");
    });
    await new Promise<void>((r) => mockTarget.listen(0, "127.0.0.1", () => r()));
    const targetPort = (mockTarget.address() as net.AddressInfo).port;

    const proxy = new DmmSplitProxy(
      {
        enabled: true,
        upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
        listenPort: 0,
        dmmOnly: true,
        extraProxyDomains: ["custom-game-cdn.jp"],
        blockAdsInProxy: true,
      },
      core
    );

    try {
      // Routing policy unit checks
      expect(proxy.shouldUseUpstream("pc-play.games.dmm.co.jp")).toBe(true);
      expect(proxy.shouldUseUpstream("osapi.dmm.com")).toBe(true);
      expect(proxy.shouldUseUpstream("assets.custom-game-cdn.jp")).toBe(true);
      expect(proxy.shouldUseUpstream("example.org")).toBe(false);
      expect(proxy.shouldUseUpstream("127.0.0.1")).toBe(false);

      const proxyPort = await proxy.start(0);

      // (a) Ad domain must be blocked with 403 by C++ core
      const blockedRes = await new Promise<string>((resolveData, reject) => {
        const sock = net.connect(proxyPort, "127.0.0.1", () => {
          sock.write("CONNECT ad.dmm.co.jp:443 HTTP/1.1\r\nHost: ad.dmm.co.jp:443\r\n\r\n");
        });
        let buf = "";
        sock.on("data", (d) => (buf += d.toString()));
        sock.on("end", () => resolveData(buf));
        sock.on("error", reject);
      });
      expect(blockedRes).toContain("403 Forbidden");

      // (b) DMM CONNECT request must be forwarded through upstream proxy tunnel
      const tunnelRes = await new Promise<string>((resolveData, reject) => {
        const sock = net.connect(proxyPort, "127.0.0.1", () => {
          sock.write(
            "CONNECT pc-play.games.dmm.co.jp:443 HTTP/1.1\r\nHost: pc-play.games.dmm.co.jp:443\r\n\r\n"
          );
        });
        let stage = 0;
        let payload = "";
        sock.on("data", (chunk) => {
          const text = chunk.toString();
          if (stage === 0 && text.includes("200 Connection Established")) {
            stage = 1;
            sock.write("HELLO_DMM");
          } else {
            payload += text;
          }
        });
        sock.on("end", () => resolveData(payload));
        sock.on("error", reject);
      });
      expect(upstreamConnectTarget).toBe("pc-play.games.dmm.co.jp:443");
      expect(tunnelRes).toBe("TUNNEL_ECHO:HELLO_DMM");

      // (c) Loopback HTTP request goes direct
      const directRes = await new Promise<string>((resolveData, reject) => {
        const sock = net.connect(proxyPort, "127.0.0.1", () => {
          sock.write(
            `GET http://127.0.0.1:${targetPort}/ping HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nConnection: close\r\n\r\n`
          );
        });
        let out = "";
        sock.on("data", (d) => (out += d.toString()));
        sock.on("end", () => resolveData(out));
        sock.on("error", reject);
      });
      expect(directRes).toContain("DIRECT_OK");

      const stats = proxy.getStats();
      expect(stats.blockedRequests).toBe(1);
      expect(stats.proxiedRequests).toBe(1);
      expect(stats.directRequests).toBe(1);
    } finally {
      await proxy.stop();
      await new Promise<void>((r) => mockUpstream.close(() => r()));
      await new Promise<void>((r) => mockTarget.close(() => r()));
      core.destroy();
    }
  });
});

describe("DesktopLauncherServer HTTP API & C++ Cache Cleanup", () => {
  test("serves UI, manages games/settings, hot-toggles proxy, and preserves IndexedDB on cache clear", async () => {
    const tmpRoot = join(tmpdir(), `dgb-launcher-${Date.now()}`);
    const launcher = new DesktopLauncherServer({
      repoRoot: REPO_ROOT,
      dbPath: join(tmpRoot, "dgb.sqlite"),
      port: 0,
      autoStartProxy: false,
    });

    try {
      const { uiUrl } = await launcher.start();

      // UI HTML served
      const htmlRes = await fetch(uiUrl);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("DMMGameBrowser");

      // Update settings: custom profiles root + enable split proxy on ephemeral port
      const customProfiles = join(tmpRoot, "isolated-vault");
      const setRes = await fetch(`${uiUrl}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profilesRootDir: customProfiles,
          proxy: {
            enabled: true,
            upstreamUrl: "http://127.0.0.1:7890",
            listenPort: 0,
            dmmOnly: true,
            extraProxyDomains: ["dmm-extension.com"],
            blockAdsInProxy: true,
          },
        }),
      });
      expect(setRes.status).toBe(200);
      const setJson = (await setRes.json()) as { proxy: { running: boolean; listenPort: number } };
      expect(setJson.proxy.running).toBe(true);
      expect(setJson.proxy.listenPort).toBeGreaterThan(0);

      // Add a game and seed fake Cache + IndexedDB files inside its isolated profile
      const createRes = await fetch(`${uiUrl}/api/games`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Test FANZA Title",
          playUrl: "https://pc-play.games.dmm.co.jp/play/test/",
          profileId: "fanza-test",
        }),
      });
      expect(createRes.status).toBe(201);
      const { game } = (await createRes.json()) as { game: { id: string } };

      const profileDir = join(customProfiles, "fanza-test");
      mkdirSync(join(profileDir, "Cache"), { recursive: true });
      mkdirSync(join(profileDir, "IndexedDB"), { recursive: true });
      writeFileSync(join(profileDir, "Cache", "tmp.bin"), Buffer.alloc(1024));
      writeFileSync(join(profileDir, "IndexedDB", "assets.pak"), Buffer.alloc(4096));

      // Clear transient cache via API -> C++ core
      const clearRes = await fetch(`${uiUrl}/api/games/${game.id}/clear-cache`, {
        method: "POST",
      });
      expect(clearRes.status).toBe(200);
      const clearData = (await clearRes.json()) as {
        reclaimedBytes: number;
        remainingBytes: number;
      };
      expect(clearData.reclaimedBytes).toBe(1024);
      expect(clearData.remainingBytes).toBe(4096);

      // Verify state reflects updated size and launcher low RSS
      const stateRes = await fetch(`${uiUrl}/api/state?sampleMemory=0`);
      const state = (await stateRes.json()) as LauncherStateResponse;
      expect(state.launcherRssMb).toBeLessThan(200);
      expect(state.games.some((g) => g.id === game.id && g.profileSizeBytes === 4096)).toBe(true);

      // Migrate profiles to a brand-new folder and verify IndexedDB moved intact
      const migratedTarget = join(tmpRoot, "moved-disk", "profiles");
      const migRes = await fetch(`${uiUrl}/api/storage/migrate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetProfilesDir: migratedTarget, removeSource: true }),
      });
      expect(migRes.status).toBe(200);
      const migJson = (await migRes.json()) as { migratedBytes: number; toDir: string };
      expect(migJson.migratedBytes).toBe(4096);
      expect(migJson.toDir).toBe(migratedTarget);

      const stateAfterMig = (await (await fetch(`${uiUrl}/api/state?sampleMemory=0`)).json()) as LauncherStateResponse;
      expect(stateAfterMig.resolvedProfilesRoot).toBe(migratedTarget);
      expect(stateAfterMig.games.some((g) => g.id === game.id && g.profileSizeBytes === 4096)).toBe(true);
    } finally {
      await launcher.stop();
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
