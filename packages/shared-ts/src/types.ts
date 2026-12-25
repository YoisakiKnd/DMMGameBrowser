export type GamePlatform = "dmm" | "fanza";

export interface GameEntry {
  id: string;
  title: string;
  platform: GamePlatform;
  playUrl: string;
  coverUrl?: string;
  /** Preferred viewport aspect or pixel size for desktop window */
  viewport?: {
    width: number;
    height: number;
  };
  /** Optional per-game CSS/JS tweaks layered on top of default DMM shell stripping */
  customCss?: string;
  mutedByDefault?: boolean;
  /** Isolated profile subdirectory name (never synced) */
  profileId?: string;
  updatedAt: number;
}

export interface CookieItem {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresUnix: number;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None";
  updatedAt: number;
}

export interface ProxyConfig {
  enabled: boolean;
  /** e.g. "http://127.0.0.1:7890" or "socks5://127.0.0.1:1080" */
  url: string;
  /** Only route matching domains through proxy (leaves rest direct) */
  dmmOnly: boolean;
}

export interface EngineMemoryProfile {
  /** Shared UA across devices reduces DMM re-login/session kick issues */
  userAgent: string;
  /** Disable Chromium site isolation so DMM nested iframes stay in 1 renderer */
  singleRendererPerGame: boolean;
  /** Cap HTTP disk cache in MB while keeping IndexedDB game assets intact */
  maxHttpCacheMb: number;
  /** Optional V8 max-old-space-size in MB */
  v8MaxHeapMb?: number;
  /** Throttle background timers/rendering when window is unfocused */
  throttleInBackground: boolean;
}

export interface SyncPayload {
  schemaVersion: 1;
  updatedAt: number;
  deviceId: string;
  games: GameEntry[];
  cookies: CookieItem[];
  proxy?: ProxyConfig;
  memoryProfile: EngineMemoryProfile;
}

export interface EncryptedEnvelope {
  v: 1;
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
}

export const DEFAULT_MEMORY_PROFILE: EngineMemoryProfile = {
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  singleRendererPerGame: true,
  maxHttpCacheMb: 512,
  v8MaxHeapMb: 1536,
  throttleInBackground: false,
};
