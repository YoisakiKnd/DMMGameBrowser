import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  decryptSyncPayload,
  encryptSyncPayload,
  WebDavSyncClient,
  type CookieItem,
  type EncryptedEnvelope,
  type SyncPayload,
} from "@dgb/shared-ts";
import type { DesktopStore, SyncSettings } from "../store/db";
import type { CefProcessManager } from "../server/cef-manager";
import {
  exportCookiesFromProfile,
  importCookiesIntoProfile,
} from "./cookie-bridge";

export interface SyncPushResult {
  mode: "webdav" | "file";
  target: string;
  gamesCount: number;
  cookiesCount: number;
  syncedAt: number;
}

export interface SyncPullResult {
  mode: "webdav" | "file";
  source: string;
  gamesMerged: number;
  cookiesImported: number;
  fromDevice: string;
  payloadUpdatedAt: number;
}

export class DesktopSyncService {
  constructor(
    private readonly store: DesktopStore,
    private readonly cef: CefProcessManager
  ) {}

  private assertProfileIdle(profileDir: string): void {
    const running = this.cef.listRunning(false);
    const conflict = running.find((r) => r.profileDir === profileDir);
    if (conflict) {
      throw new Error(
        `请先关闭正在使用该 Profile 的游戏窗口「${conflict.title}」，再进行 Cookie 读写。`
      );
    }
  }

  private requireCefBinary(): string {
    const bin = this.cef.resolveCefBinary();
    if (!bin) {
      throw new Error('CEF Alloy binary not built yet. Run "bun run build:cef" first.');
    }
    return bin;
  }

  async exportCookies(profileId: string): Promise<CookieItem[]> {
    const bin = this.requireCefBinary();
    const profileDir = this.store.resolveProfilePath(profileId);
    this.assertProfileIdle(profileDir);
    return exportCookiesFromProfile(bin, profileDir);
  }

  async importCookies(profileId: string, cookies: CookieItem[]): Promise<number> {
    const bin = this.requireCefBinary();
    const profileDir = this.store.resolveProfilePath(profileId);
    this.assertProfileIdle(profileDir);
    const { importedCount } = await importCookiesIntoProfile(bin, profileDir, cookies);
    return importedCount;
  }

  async pushSync(override?: Partial<SyncSettings>): Promise<SyncPushResult> {
    const settings = this.store.getSettings();
    const syncCfg: SyncSettings = { ...settings.sync, ...(override ?? {}) };

    if (!syncCfg.passphrase.trim()) {
      throw new Error("请先设置端到端加密口令（Passphrase），Cookie 绝不明文同步。");
    }

    const cookies = await this.exportCookies(syncCfg.defaultProfileId);
    const games = this.store.listGames();
    const now = Date.now();

    const payload: SyncPayload = {
      schemaVersion: 1,
      updatedAt: now,
      deviceId: syncCfg.deviceName || `${process.platform}-${process.arch}`,
      games,
      cookies,
      proxy: {
        enabled: settings.proxy.enabled,
        url: settings.proxy.upstreamUrl,
        dmmOnly: settings.proxy.dmmOnly,
      },
      memoryProfile: settings.memoryProfile,
    };

    let target = "";
    if (syncCfg.mode === "webdav") {
      if (!syncCfg.webdavUrl.trim()) {
        throw new Error("请填写 WebDAV 同步文件完整 URL。");
      }
      const client = new WebDavSyncClient({
        endpointUrl: syncCfg.webdavUrl.trim(),
        username: syncCfg.webdavUsername,
        password: syncCfg.webdavPassword,
        passphrase: syncCfg.passphrase,
      });
      await client.push(payload);
      target = syncCfg.webdavUrl.trim();
    } else {
      const rawPath = syncCfg.localSyncFilePath.trim();
      if (!rawPath) {
        throw new Error("请填写本地加密同步文件路径（例如 ./sync.enc.json 或 iCloud Drive 目录）。");
      }
      const filePath = this.store.resolveDataPath(rawPath);
      const envelope = await encryptSyncPayload(payload, syncCfg.passphrase);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, JSON.stringify(envelope, null, 2), "utf8");
      target = filePath;
    }

    this.store.saveSettings({
      sync: { ...syncCfg, lastSyncedAt: now },
    });

    return {
      mode: syncCfg.mode,
      target,
      gamesCount: games.length,
      cookiesCount: cookies.length,
      syncedAt: now,
    };
  }

  async pullSync(override?: Partial<SyncSettings>): Promise<SyncPullResult> {
    const settings = this.store.getSettings();
    const syncCfg: SyncSettings = { ...settings.sync, ...(override ?? {}) };

    if (!syncCfg.passphrase.trim()) {
      throw new Error("请填写端到端解密口令（Passphrase）。");
    }

    let payload: SyncPayload | null = null;
    let source = "";

    if (syncCfg.mode === "webdav") {
      if (!syncCfg.webdavUrl.trim()) {
        throw new Error("请填写 WebDAV 同步文件完整 URL。");
      }
      const client = new WebDavSyncClient({
        endpointUrl: syncCfg.webdavUrl.trim(),
        username: syncCfg.webdavUsername,
        password: syncCfg.webdavPassword,
        passphrase: syncCfg.passphrase,
      });
      payload = await client.pull();
      source = syncCfg.webdavUrl.trim();
    } else {
      const rawPath = syncCfg.localSyncFilePath.trim();
      const filePath = rawPath ? this.store.resolveDataPath(rawPath) : "";
      if (!filePath || !existsSync(filePath)) {
        throw new Error(`未找到本地加密同步文件：${filePath || rawPath}`);
      }
      const envelope = JSON.parse(readFileSync(filePath, "utf8")) as EncryptedEnvelope;
      payload = await decryptSyncPayload(envelope, syncCfg.passphrase);
      source = filePath;
    }

    if (!payload) {
      throw new Error("远端尚未存在同步文件，请先在一台设备上执行「加密推送」。");
    }

    // Merge game entries
    let gamesMerged = 0;
    for (const g of payload.games ?? []) {
      if (g.title && g.playUrl) {
        this.store.upsertGame(g);
        gamesMerged++;
      }
    }

    // Restore memory profile & optional proxy preference
    const nextPatch: Partial<typeof settings> = {
      sync: { ...syncCfg, lastSyncedAt: Date.now() },
    };
    if (payload.memoryProfile) {
      nextPatch.memoryProfile = payload.memoryProfile;
    }
    this.store.saveSettings(nextPatch);

    // Inject decrypted allowlisted cookies directly into target CEF profile
    const cookiesImported =
      payload.cookies && payload.cookies.length > 0
        ? await this.importCookies(syncCfg.defaultProfileId, payload.cookies)
        : 0;

    return {
      mode: syncCfg.mode,
      source,
      gamesMerged,
      cookiesImported,
      fromDevice: payload.deviceId,
      payloadUpdatedAt: payload.updatedAt,
    };
  }
}
