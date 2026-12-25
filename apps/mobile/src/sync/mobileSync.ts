import {
  decryptSyncPayload,
  encryptSyncPayload,
  WebDavSyncClient,
  type EncryptedEnvelope,
  type SyncPayload,
} from "@dgb/shared-ts";
import type { MobileCookieBridge } from "../native/MobileWebViewBridge";
import type { MobileStore } from "../storage/mobileStore";

/**
 * Cross-platform E2E encrypted sync service for React Native mobile.
 * Uses the exact same AES-256-GCM envelope format as apps/desktop so
 * desktop (Win/Mac/Linux) and mobile (iOS/Android) stay 100% interoperable.
 */
export class MobileSyncService {
  constructor(
    private readonly store: MobileStore,
    private readonly cookies: MobileCookieBridge
  ) {}

  async createEncryptedEnvelope(passphraseOverride?: string): Promise<EncryptedEnvelope> {
    const state = await this.store.load();
    const passphrase = passphraseOverride ?? state.sync.passphrase;
    if (!passphrase.trim()) {
      throw new Error("Encryption passphrase is required");
    }

    const exportedCookies = await this.cookies.exportAllowlistedCookies();
    const payload: SyncPayload = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      deviceId: state.sync.deviceName || "Mobile-Device",
      games: state.games,
      cookies: exportedCookies,
      memoryProfile: state.memoryProfile,
    };
    return encryptSyncPayload(payload, passphrase);
  }

  async applyEncryptedEnvelope(
    envelope: EncryptedEnvelope,
    passphraseOverride?: string
  ): Promise<{ gamesMerged: number; cookiesImported: number; fromDevice: string }> {
    const state = await this.store.load();
    const passphrase = passphraseOverride ?? state.sync.passphrase;
    if (!passphrase.trim()) {
      throw new Error("Decryption passphrase is required");
    }

    const payload = await decryptSyncPayload(envelope, passphrase);
    const mergedState = await this.store.mergeGames(payload.games ?? []);
    if (payload.memoryProfile) {
      mergedState.memoryProfile = payload.memoryProfile;
    }
    mergedState.sync.lastSyncedAt = Date.now();
    await this.store.save(mergedState);

    const cookiesImported =
      payload.cookies && payload.cookies.length > 0
        ? await this.cookies.importAllowlistedCookies(payload.cookies)
        : 0;

    return {
      gamesMerged: payload.games?.length ?? 0,
      cookiesImported,
      fromDevice: payload.deviceId,
    };
  }

  async pushToWebDav(): Promise<{ gamesCount: number; cookiesCount: number }> {
    const state = await this.store.load();
    if (!state.sync.webdavUrl.trim() || !state.sync.passphrase.trim()) {
      throw new Error("WebDAV URL and encryption passphrase are required");
    }

    const exportedCookies = await this.cookies.exportAllowlistedCookies();
    const payload: SyncPayload = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      deviceId: state.sync.deviceName || "Mobile-Device",
      games: state.games,
      cookies: exportedCookies,
      memoryProfile: state.memoryProfile,
    };

    const client = new WebDavSyncClient({
      endpointUrl: state.sync.webdavUrl.trim(),
      username: state.sync.webdavUsername,
      password: state.sync.webdavPassword,
      passphrase: state.sync.passphrase,
    });
    await client.push(payload);

    state.sync.lastSyncedAt = Date.now();
    await this.store.save(state);
    return { gamesCount: state.games.length, cookiesCount: exportedCookies.length };
  }

  async pullFromWebDav(): Promise<{
    gamesMerged: number;
    cookiesImported: number;
    fromDevice: string;
  }> {
    const state = await this.store.load();
    if (!state.sync.webdavUrl.trim() || !state.sync.passphrase.trim()) {
      throw new Error("WebDAV URL and decryption passphrase are required");
    }

    const client = new WebDavSyncClient({
      endpointUrl: state.sync.webdavUrl.trim(),
      username: state.sync.webdavUsername,
      password: state.sync.webdavPassword,
      passphrase: state.sync.passphrase,
    });
    const payload = await client.pull();
    if (!payload) {
      throw new Error("Remote WebDAV sync file does not exist yet");
    }

    const mergedState = await this.store.mergeGames(payload.games ?? []);
    if (payload.memoryProfile) {
      mergedState.memoryProfile = payload.memoryProfile;
    }
    mergedState.sync.lastSyncedAt = Date.now();
    await this.store.save(mergedState);

    const cookiesImported =
      payload.cookies && payload.cookies.length > 0
        ? await this.cookies.importAllowlistedCookies(payload.cookies)
        : 0;

    return {
      gamesMerged: payload.games?.length ?? 0,
      cookiesImported,
      fromDevice: payload.deviceId,
    };
  }
}
