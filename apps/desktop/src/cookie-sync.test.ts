import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DesktopLauncherServer } from "./server/launcher-server";
import { normalizeIncomingCookies } from "./sync/cookie-bridge";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("Real CEF CefCookieManager Export / Inject & E2E Sync Roundtrip", () => {
  test("normalizes Chrome Cookie-Editor format into standard CookieItem[]", () => {
    const normalized = normalizeIncomingCookies([
      {
        name: "login_session_id",
        value: "abc123",
        domain: ".dmm.co.jp",
        path: "/",
        expirationDate: 1900000000.5,
        secure: true,
        httpOnly: true,
        sameSite: "no_restriction",
      },
    ]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.expiresUnix).toBe(1900000000);
    expect(normalized[0]?.sameSite).toBe("None");
    expect(normalized[0]?.httpOnly).toBe(true);
  });

  test("injects & exports HttpOnly cookies via real CEF and syncs E2E across two isolated profiles", async () => {
    const tmpRoot = join(tmpdir(), `dgb-cookie-e2e-${Date.now()}`);
    const syncFile = join(tmpRoot, "cloud-drive", "sync.enc.json");

    const deviceA = new DesktopLauncherServer({
      repoRoot: REPO_ROOT,
      dbPath: join(tmpRoot, "deviceA.sqlite"),
      port: 0,
      autoStartProxy: false,
    });
    const deviceB = new DesktopLauncherServer({
      repoRoot: REPO_ROOT,
      dbPath: join(tmpRoot, "deviceB.sqlite"),
      port: 0,
      autoStartProxy: false,
    });

    try {
      const a = await deviceA.start();
      const b = await deviceB.start();

      // Configure Device A isolated profiles root
      await fetch(`${a.uiUrl}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profilesRootDir: join(tmpRoot, "profiles-A"),
          sync: {
            mode: "file",
            localSyncFilePath: syncFile,
            passphrase: "my-secret-sync-passphrase",
            defaultProfileId: "fanza-shared",
            deviceName: "Device-A-Mac",
            webdavUrl: "",
            webdavUsername: "",
            webdavPassword: "",
            lastSyncedAt: null,
          },
        }),
      });

      // 1. Inject cookies into Device A via real CEF CefCookieManager (including an ad cookie to be filtered)
      const importRes = await fetch(`${a.uiUrl}/api/cookies/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: "fanza-shared",
          cookies: [
            {
              name: "login_session_id",
              value: "dmm-secret-httponly-token-999",
              domain: ".dmm.co.jp",
              path: "/",
              expiresUnix: Math.floor(Date.now() / 1000) + 86400 * 30,
              secure: true,
              httpOnly: true,
              sameSite: "None",
            },
            {
              name: "age_check_done",
              value: "1",
              domain: "pc-play.games.dmm.co.jp",
              path: "/",
              expiresUnix: Math.floor(Date.now() / 1000) + 86400 * 30,
              secure: true,
              httpOnly: false,
              sameSite: "Lax",
            },
            {
              name: "ad_tracker_id",
              value: "should-never-import",
              domain: ".doubleclick.net",
              path: "/",
              expiresUnix: Math.floor(Date.now() / 1000) + 86400,
              secure: true,
              httpOnly: false,
              sameSite: "None",
            },
          ],
        }),
      });
      expect(importRes.status).toBe(200);
      const importJson = (await importRes.json()) as { importedCount: number };
      expect(importJson.importedCount).toBe(2);

      // 2. Verify real export back from Device A CEF profile
      const exportResA = await fetch(`${a.uiUrl}/api/cookies/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: "fanza-shared", includeValues: true }),
      });
      expect(exportResA.status).toBe(200);
      const exportJsonA = (await exportResA.json()) as {
        count: number;
        cookies: Array<{ name: string; value: string; httpOnly: boolean; secure: boolean; domain: string }>;
      };
      expect(exportJsonA.count).toBe(2);
      const sessionA = exportJsonA.cookies.find((c) => c.name === "login_session_id");
      expect(sessionA?.value).toBe("dmm-secret-httponly-token-999");
      expect(sessionA?.httpOnly).toBe(true);
      expect(sessionA?.secure).toBe(true);
      expect(sessionA?.domain).toBe(".dmm.co.jp");

      // 3. Device A pushes encrypted sync envelope to cloud file
      const pushRes = await fetch(`${a.uiUrl}/api/sync/push`, { method: "POST" });
      expect(pushRes.status).toBe(200);
      const pushJson = (await pushRes.json()) as { cookiesCount: number; gamesCount: number };
      expect(pushJson.cookiesCount).toBe(2);

      // Verify ciphertext on disk contains NO plaintext cookie values
      const rawEncrypted = readFileSync(syncFile, "utf8");
      expect(rawEncrypted).toContain("AES-256-GCM");
      expect(rawEncrypted.includes("dmm-secret-httponly-token-999")).toBe(false);

      // 4. Device B (brand-new empty profile) pulls & decrypts sync file and injects into its CEF profile
      await fetch(`${b.uiUrl}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profilesRootDir: join(tmpRoot, "profiles-B"),
          sync: {
            mode: "file",
            localSyncFilePath: syncFile,
            passphrase: "my-secret-sync-passphrase",
            defaultProfileId: "fanza-shared",
            deviceName: "Device-B-Win",
            webdavUrl: "",
            webdavUsername: "",
            webdavPassword: "",
            lastSyncedAt: null,
          },
        }),
      });

      const pullRes = await fetch(`${b.uiUrl}/api/sync/pull`, { method: "POST" });
      expect(pullRes.status).toBe(200);
      const pullJson = (await pullRes.json()) as {
        cookiesImported: number;
        fromDevice: string;
      };
      expect(pullJson.fromDevice).toBe("Device-A-Mac");
      expect(pullJson.cookiesImported).toBe(2);

      // 5. Export from Device B's real CEF CookieManager to prove cross-device session arrived intact
      const exportResB = await fetch(`${b.uiUrl}/api/cookies/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: "fanza-shared", includeValues: true }),
      });
      const exportJsonB = (await exportResB.json()) as {
        count: number;
        cookies: Array<{ name: string; value: string; httpOnly: boolean }>;
      };
      expect(exportJsonB.count).toBe(2);
      const sessionB = exportJsonB.cookies.find((c) => c.name === "login_session_id");
      expect(sessionB?.value).toBe("dmm-secret-httponly-token-999");
      expect(sessionB?.httpOnly).toBe(true);
    } finally {
      await deviceA.stop();
      await deviceB.stop();
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30_000);
});
