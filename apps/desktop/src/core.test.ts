import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildDmmShellStripCss,
  buildDmmShellStripJs,
  DEFAULT_MEMORY_PROFILE,
  decryptSyncPayload,
  encryptSyncPayload,
  type SyncPayload,
} from "@dgb/shared-ts";
import { NativeCore } from "./ffi/core";

describe("Desktop Bun <-> C++20 Core FFI", () => {
  test("ad blocker blocks ads and allows DMM gameplay domains", () => {
    const core = new NativeCore();
    try {
      expect(NativeCore.version).toBe("0.1.0");
      expect(core.shouldBlockUrl("https://ad.dmm.co.jp/banner")).toBe(true);
      expect(core.shouldBlockUrl("https://doubleclick.net/pixel")).toBe(true);
      expect(core.shouldBlockUrl("https://pc-play.games.dmm.co.jp/play/game/")).toBe(false);
      expect(core.shouldBlockUrl("https://osapi.dmm.com/gadgets/ifr")).toBe(false);

      expect(core.addBlockDomain("custom-tracker.test")).toBe(true);
      expect(core.shouldBlockUrl("https://cdn.custom-tracker.test/a.js")).toBe(true);
    } finally {
      core.destroy();
    }
  });

  test("cookie sync domain allowlist filters DMM/FANZA auth domains only", () => {
    const core = new NativeCore();
    try {
      expect(core.isSyncableCookieDomain(".dmm.co.jp")).toBe(true);
      expect(core.isSyncableCookieDomain("accounts.dmm.com")).toBe(true);
      expect(core.isSyncableCookieDomain("ad.dmm.co.jp")).toBe(false);
      expect(core.isSyncableCookieDomain("google.com")).toBe(false);
    } finally {
      core.destroy();
    }
  });

  test("profile storage manager clears HTTP cache without deleting IndexedDB", () => {
    const core = new NativeCore();
    const dir = join(tmpdir(), `dgb-bun-test-${Date.now()}`);
    try {
      mkdirSync(join(dir, "Cache"), { recursive: true });
      mkdirSync(join(dir, "IndexedDB"), { recursive: true });
      writeFileSync(join(dir, "Cache", "banner.bin"), Buffer.alloc(512));
      writeFileSync(join(dir, "IndexedDB", "assets.pack"), Buffer.alloc(2048));

      expect(core.getProfileDirSize(dir)).toBe(2560n);
      expect(core.clearHttpCache(dir)).toBe(512n);
      expect(core.getProfileDirSize(dir)).toBe(2048n);
    } finally {
      core.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("@dgb/shared-ts E2E sync & shell stripping", () => {
  test("encrypts and decrypts SyncPayload with AES-256-GCM", async () => {
    const payload: SyncPayload = {
      schemaVersion: 1,
      updatedAt: 1735050000000,
      deviceId: "test-device",
      games: [],
      cookies: [
        {
          name: "login_session_id",
          value: "secret-token",
          domain: ".dmm.co.jp",
          path: "/",
          expiresUnix: 0,
          secure: true,
          httpOnly: true,
          sameSite: "None",
          updatedAt: 1735050000000,
        },
      ],
      memoryProfile: DEFAULT_MEMORY_PROFILE,
    };

    const enc = await encryptSyncPayload(payload, "strong-passphrase");
    expect(enc.ciphertextB64.includes("secret-token")).toBe(false);

    const dec = await decryptSyncPayload(enc, "strong-passphrase");
    expect(dec.cookies[0]?.value).toBe("secret-token");
  });

  test("generates DMM shell stripping CSS and JS", () => {
    expect(buildDmmShellStripCss()).toContain("#game_frame");
    expect(buildDmmShellStripJs()).toContain("__DGB_SHELL_STRIPPED__");
  });
});
