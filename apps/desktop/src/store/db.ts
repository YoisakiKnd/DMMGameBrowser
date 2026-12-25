import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DEFAULT_MEMORY_PROFILE, type EngineMemoryProfile, type GameEntry } from "@dgb/shared-ts";

export interface SplitProxySettings {
  enabled: boolean;
  /** Upstream Japanese proxy, e.g. "http://127.0.0.1:7890" or "socks5://127.0.0.1:1080" */
  upstreamUrl: string;
  /** Local listening port for the built-in split proxy (0 = auto) */
  listenPort: number;
  /** If true, only DMM/FANZA & extraProxyDomains use upstream; everything else goes direct */
  dmmOnly: boolean;
  /** Additional game CDN/API domain suffixes to route through upstream proxy */
  extraProxyDomains: string[];
  /** Also block ads/trackers inside the proxy using C++ NativeCore */
  blockAdsInProxy: boolean;
}

export interface SyncSettings {
  mode: "webdav" | "file";
  /** WebDAV full file URL, e.g. https://dav.jianguoyun.com/dav/DMMGameBrowser/sync.enc.json */
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  /** Local cloud-synced file path, e.g. ~/Library/Mobile Documents/com~apple~CloudDocs/DMMGameBrowser/sync.enc.json */
  localSyncFilePath: string;
  /** End-to-end encryption passphrase (AES-256-GCM PBKDF2) */
  passphrase: string;
  /** Default profile to export/import cookies for during sync */
  defaultProfileId: string;
  deviceName: string;
  autoSyncOnExit: boolean;
  lastSyncedAt: number | null;
}

export interface DesktopSettings {
  /** Isolated root folder where all game IndexedDB/Caches/Cookies live */
  profilesRootDir: string;
  /** Directory where lossless game PNG screenshots (Cmd/Ctrl+Shift+S) are saved */
  screenshotsDir: string;
  theme?: "dark" | "light";
  stripShellByDefault: boolean;
  lowMemoryByDefault: boolean;
  proxy: SplitProxySettings;
  memoryProfile: EngineMemoryProfile;
  sync: SyncSettings;
}

export function createDefaultSettings(): DesktopSettings {
  return {
    // Stored as portable relative paths by default so moving the entire folder
    // to another drive/PC works seamlessly with zero C:\ drive writes.
    profilesRootDir: "./profiles",
    screenshotsDir: "./screenshots",
    theme: "dark",
    stripShellByDefault: true,
    lowMemoryByDefault: true,
    proxy: {
      enabled: false,
      upstreamUrl: "http://127.0.0.1:7890",
      listenPort: 17890,
      dmmOnly: true,
      extraProxyDomains: ["dmm-extension.com", "dmmgames.com"],
      blockAdsInProxy: true,
    },
    memoryProfile: { ...DEFAULT_MEMORY_PROFILE },
    sync: {
      mode: "file",
      webdavUrl: "",
      webdavUsername: "",
      webdavPassword: "",
      localSyncFilePath: "./sync.enc.json",
      passphrase: "",
      defaultProfileId: "dmm-shared",
      deviceName: `${process.platform}-${process.arch}`,
      autoSyncOnExit: false,
      lastSyncedAt: null,
    },
  };
}

export interface BuiltinGamePreset extends Omit<GameEntry, "updatedAt"> {
  category: string;
  featured?: boolean;
}

export const BUILTIN_GAME_PRESETS: BuiltinGamePreset[] = [
  {
    id: "dmm-games-portal",
    title: "DMM GAMES 入口",
    platform: "dmm",
    playUrl: "https://games.dmm.com/",
    viewport: { width: 1280, height: 760 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "官方大厅",
    featured: true,
  },
  {
    id: "fanza-games-portal",
    title: "FANZA GAMES 入口",
    platform: "fanza",
    playUrl: "https://games.dmm.co.jp/",
    viewport: { width: 1280, height: 760 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "官方大厅",
    featured: true,
  },
  {
    id: "kancolle",
    title: "舰队 Collection（艦これ）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/kancolle",
    viewport: { width: 1200, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "养成 / 策略",
    featured: true,
  },
  {
    id: "twinklestarknights",
    title: "闪耀星骑士（ティンクルスターナイツ）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/twinklestarknights",
    viewport: { width: 1280, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "回合制 RPG",
    featured: true,
  },
  {
    id: "twinklestarknights-x",
    title: "闪耀星骑士 X（FANZA R18）",
    platform: "fanza",
    playUrl: "https://play.games.dmm.co.jp/game/twinklestarknightsx",
    viewport: { width: 1280, height: 720 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "回合制 RPG",
    featured: true,
  },
  {
    id: "aigis",
    title: "千年战争 Aigis（千年戦争アイギス）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/aigis",
    viewport: { width: 1280, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "塔防 RPG",
    featured: true,
  },
  {
    id: "flower-knight-girl",
    title: "花骑士（FLOWER KNIGHT GIRL）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/flower",
    viewport: { width: 1136, height: 640 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "美少女 RPG",
    featured: true,
  },
  {
    id: "tohken",
    title: "刀剑乱舞 ONLINE（刀剣乱舞）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/tohken",
    viewport: { width: 1136, height: 640 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "育成模拟",
  },
  {
    id: "oshirore",
    title: "御城 Project:RE（城プロ:RE）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/oshirore",
    viewport: { width: 1275, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "塔防 RPG",
  },
  {
    id: "misttrain",
    title: "迷雾列车少女（ミストトレインガールズ）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/misttrain",
    viewport: { width: 1280, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "指令 RPG",
  },
  {
    id: "kamihime",
    title: "神姬 PROJECT（神姫PROJECT）",
    platform: "dmm",
    playUrl: "https://play.games.dmm.com/game/kamihime",
    viewport: { width: 1280, height: 720 },
    profileId: "dmm-shared",
    mutedByDefault: false,
    category: "回合制 RPG",
  },
  {
    id: "aigis-r",
    title: "千年战争 Aigis R（FANZA R18）",
    platform: "fanza",
    playUrl: "https://play.games.dmm.co.jp/game/aigis",
    viewport: { width: 1280, height: 720 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "塔防 RPG",
  },
  {
    id: "flower-x",
    title: "花骑士 X（FANZA R18）",
    platform: "fanza",
    playUrl: "https://play.games.dmm.co.jp/game/flower-x",
    viewport: { width: 1136, height: 640 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "美少女 RPG",
  },
  {
    id: "misttrain-x",
    title: "迷雾列车少女 X（FANZA R18）",
    platform: "fanza",
    playUrl: "https://play.games.dmm.co.jp/game/misttrainx",
    viewport: { width: 1280, height: 720 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "指令 RPG",
  },
  {
    id: "kamihime-r",
    title: "神姬 PROJECT R（FANZA R18）",
    platform: "fanza",
    playUrl: "https://play.games.dmm.co.jp/game/kamihimex",
    viewport: { width: 1280, height: 720 },
    profileId: "fanza-shared",
    mutedByDefault: false,
    category: "回合制 RPG",
  },
];

const SEED_GAMES: Omit<GameEntry, "updatedAt">[] = BUILTIN_GAME_PRESETS.filter(
  (g) => g.featured
);

interface GameRow {
  id: string;
  title: string;
  platform: "dmm" | "fanza";
  play_url: string;
  cover_url: string | null;
  viewport_width: number;
  viewport_height: number;
  custom_css: string | null;
  muted_by_default: number;
  profile_id: string;
  updated_at: number;
  last_played_at: number | null;
}

export interface StoredGame extends GameEntry {
  profileId: string;
  lastPlayedAt: number | null;
}

export class DesktopStore {
  private readonly db: Database;
  private readonly defaults: DesktopSettings;
  public readonly dataRoot: string;

  constructor(dbPath: string, dataRoot: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.dataRoot = resolve(dataRoot);
    this.defaults = createDefaultSettings();
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'dmm',
        play_url TEXT NOT NULL,
        cover_url TEXT,
        viewport_width INTEGER NOT NULL DEFAULT 1280,
        viewport_height INTEGER NOT NULL DEFAULT 760,
        custom_css TEXT,
        muted_by_default INTEGER NOT NULL DEFAULT 0,
        profile_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        last_played_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const countRow = this.db.query("SELECT COUNT(*) as cnt FROM games").get() as { cnt: number };
    if (countRow.cnt === 0) {
      const now = Date.now();
      for (const seed of SEED_GAMES) {
        this.upsertGame({ ...seed, updatedAt: now });
      }
    }
  }

  private rowToGame(row: GameRow): StoredGame {
    return {
      id: row.id,
      title: row.title,
      platform: row.platform,
      playUrl: row.play_url,
      coverUrl: row.cover_url ?? undefined,
      viewport: { width: row.viewport_width, height: row.viewport_height },
      customCss: row.custom_css ?? undefined,
      mutedByDefault: row.muted_by_default === 1,
      profileId: row.profile_id,
      updatedAt: row.updated_at,
      lastPlayedAt: row.last_played_at,
    };
  }

  listGames(): StoredGame[] {
    const rows = this.db
      .query(
        "SELECT * FROM games ORDER BY COALESCE(last_played_at, 0) DESC, updated_at DESC"
      )
      .all() as GameRow[];
    return rows.map((r) => this.rowToGame(r));
  }

  getGame(id: string): StoredGame | null {
    const row = this.db.query("SELECT * FROM games WHERE id = ?").get(id) as GameRow | null;
    return row ? this.rowToGame(row) : null;
  }

  upsertGame(input: Partial<GameEntry> & { title: string; playUrl: string }): StoredGame {
    const now = Date.now();
    const id =
      input.id?.trim() ||
      `game-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = this.getGame(id);
    const platform: "dmm" | "fanza" =
      input.platform ??
      (input.playUrl.includes("dmm.co.jp") ? "fanza" : "dmm");
    const profileId =
      input.profileId?.trim() ||
      existing?.profileId ||
      (platform === "fanza" ? "fanza-shared" : "dmm-shared");
    const width = input.viewport?.width ?? existing?.viewport?.width ?? 1280;
    const height = input.viewport?.height ?? existing?.viewport?.height ?? 760;

    this.db
      .query(`
        INSERT INTO games (
          id, title, platform, play_url, cover_url,
          viewport_width, viewport_height, custom_css,
          muted_by_default, profile_id, updated_at, last_played_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          platform = excluded.platform,
          play_url = excluded.play_url,
          cover_url = excluded.cover_url,
          viewport_width = excluded.viewport_width,
          viewport_height = excluded.viewport_height,
          custom_css = excluded.custom_css,
          muted_by_default = excluded.muted_by_default,
          profile_id = excluded.profile_id,
          updated_at = excluded.updated_at
      `)
      .run(
        id,
        input.title.trim(),
        platform,
        input.playUrl.trim(),
        input.coverUrl?.trim() || null,
        width,
        height,
        input.customCss ?? null,
        input.mutedByDefault ? 1 : 0,
        profileId,
        input.updatedAt ?? now,
        existing?.lastPlayedAt ?? null
      );

    return this.getGame(id)!;
  }

  markGamePlayed(id: string): void {
    this.db
      .query("UPDATE games SET last_played_at = ? WHERE id = ?")
      .run(Date.now(), id);
  }

  deleteGame(id: string): boolean {
    const res = this.db.query("DELETE FROM games WHERE id = ?").run(id);
    return res.changes > 0;
  }

  getSettings(): DesktopSettings {
    const row = this.db
      .query("SELECT value_json FROM kv_settings WHERE key = 'desktop_settings'")
      .get() as { value_json: string } | null;

    if (!row) return structuredClone(this.defaults);
    try {
      const saved = JSON.parse(row.value_json) as Partial<DesktopSettings>;
      return {
        ...this.defaults,
        ...saved,
        proxy: {
          ...this.defaults.proxy,
          ...(saved.proxy ?? {}),
        },
        memoryProfile: {
          ...this.defaults.memoryProfile,
          ...(saved.memoryProfile ?? {}),
        },
        sync: {
          ...this.defaults.sync,
          ...(saved.sync ?? {}),
        },
      };
    } catch {
      return structuredClone(this.defaults);
    }
  }

  saveSettings(patch: Partial<DesktopSettings>): DesktopSettings {
    const current = this.getSettings();
    const merged: DesktopSettings = {
      ...current,
      ...patch,
      proxy: {
        ...current.proxy,
        ...(patch.proxy ?? {}),
      },
      memoryProfile: {
        ...current.memoryProfile,
        ...(patch.memoryProfile ?? {}),
      },
      sync: {
        ...current.sync,
        ...(patch.sync ?? {}),
      },
    };

    this.db
      .query(`
        INSERT INTO kv_settings (key, value_json, updated_at)
        VALUES ('desktop_settings', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(JSON.stringify(merged), Date.now());

    return merged;
  }

  /** Resolves a stored path: relative paths anchor to dataRoot for full portability. */
  resolveDataPath(storedPath: string): string {
    const trimmed = storedPath.trim();
    if (!trimmed) return this.dataRoot;
    return isAbsolute(trimmed) ? resolve(trimmed) : resolve(this.dataRoot, trimmed);
  }

  getResolvedProfilesRoot(): string {
    return this.resolveDataPath(this.getSettings().profilesRootDir);
  }

  getResolvedScreenshotsDir(): string {
    return this.resolveDataPath(this.getSettings().screenshotsDir);
  }

  getResolvedLocalSyncFilePath(overridePath?: string): string {
    return this.resolveDataPath(overridePath ?? this.getSettings().sync.localSyncFilePath);
  }

  resolveProfilePath(profileId: string): string {
    const safeId = profileId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default";
    return resolve(this.getResolvedProfilesRoot(), safeId);
  }

  close(): void {
    this.db.close();
  }
}
