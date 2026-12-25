import {
  DEFAULT_MEMORY_PROFILE,
  type EngineMemoryProfile,
  type GameEntry,
} from "@dgb/shared-ts";

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** Zero-dependency in-memory storage fallback (used in tests & previews). */
export class MemoryKeyValueStorage implements KeyValueStorage {
  private readonly map = new Map<string, string>();
  async getItem(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async removeItem(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export interface MobileSyncConfig {
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  passphrase: string;
  deviceName: string;
  lastSyncedAt: number | null;
}

export interface MobileAppState {
  games: GameEntry[];
  stripShell: boolean;
  proxyUrl: string;
  memoryProfile: EngineMemoryProfile;
  sync: MobileSyncConfig;
}

const STORAGE_KEY = "dgb_mobile_state_v1";

export function createDefaultMobileState(): MobileAppState {
  const now = Date.now();
  return {
    games: [
      {
        id: "dmm-games-portal",
        title: "DMM GAMES 入口",
        platform: "dmm",
        playUrl: "https://games.dmm.com/",
        updatedAt: now,
      },
      {
        id: "fanza-games-portal",
        title: "FANZA GAMES 入口",
        platform: "fanza",
        playUrl: "https://games.dmm.co.jp/",
        updatedAt: now,
      },
    ],
    stripShell: true,
    proxyUrl: "",
    memoryProfile: { ...DEFAULT_MEMORY_PROFILE },
    sync: {
      webdavUrl: "",
      webdavUsername: "",
      webdavPassword: "",
      passphrase: "",
      deviceName: "Mobile-Device",
      lastSyncedAt: null,
    },
  };
}

export class MobileStore {
  constructor(private readonly storage: KeyValueStorage) {}

  async load(): Promise<MobileAppState> {
    const raw = await this.storage.getItem(STORAGE_KEY);
    const defaults = createDefaultMobileState();
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Partial<MobileAppState>;
      return {
        ...defaults,
        ...parsed,
        memoryProfile: {
          ...defaults.memoryProfile,
          ...(parsed.memoryProfile ?? {}),
        },
        sync: {
          ...defaults.sync,
          ...(parsed.sync ?? {}),
        },
      };
    } catch {
      return defaults;
    }
  }

  async save(state: MobileAppState): Promise<void> {
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  async mergeGames(incoming: GameEntry[]): Promise<MobileAppState> {
    const state = await this.load();
    const byId = new Map<string, GameEntry>();
    for (const g of state.games) byId.set(g.id, g);
    for (const g of incoming) {
      const prev = byId.get(g.id);
      if (!prev || g.updatedAt >= prev.updatedAt) {
        byId.set(g.id, g);
      }
    }
    state.games = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    await this.save(state);
    return state;
  }
}
