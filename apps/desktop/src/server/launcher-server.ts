import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import embeddedUiHtml from "../ui/index.html" with { type: "text" };
import { NativeCore } from "../ffi/core";
import { DmmSplitProxy, type SplitProxyStats } from "../proxy/split-proxy";
import {
  BUILTIN_GAME_PRESETS,
  DesktopStore,
  type DesktopSettings,
  type StoredGame,
  type SyncSettings,
} from "../store/db";
import {
  maskCookiesForPreview,
  normalizeIncomingCookies,
} from "../sync/cookie-bridge";
import { DesktopSyncService } from "../sync/sync-service";
import { CefProcessManager, type RunningGameInfo } from "./cef-manager";

export interface EnrichedGame extends StoredGame {
  profileDir: string;
  profileSizeBytes: number;
  running: boolean;
}

export interface LauncherStateResponse {
  coreVersion: string;
  bunVersion: string;
  launcherRssMb: number;
  cefBinaryReady: boolean;
  portableMode: boolean;
  dataRoot: string;
  resolvedProfilesRoot: string;
  resolvedScreenshotsDir: string;
  settings: DesktopSettings;
  proxy: SplitProxyStats;
  games: EnrichedGame[];
  profiles: string[];
  runningGames: RunningGameInfo[];
  totalStorageBytes: number;
}

export interface LauncherServerOptions {
  repoRoot: string;
  dataRoot?: string;
  portableMode?: boolean;
  dbPath?: string;
  port?: number;
  autoStartProxy?: boolean;
}

export class DesktopLauncherServer {
  public readonly core: NativeCore;
  public readonly store: DesktopStore;
  public readonly proxy: DmmSplitProxy;
  public readonly cef: CefProcessManager;
  public readonly sync: DesktopSyncService;

  private server: ReturnType<typeof Bun.serve> | null = null;
  private readonly uiHtmlPath: string;

  constructor(private readonly opts: LauncherServerOptions) {
    this.core = new NativeCore();
    const dataRoot = opts.dataRoot ?? resolve(opts.repoRoot, ".dgb-data");
    const dbPath = opts.dbPath ?? resolve(dataRoot, "dgb.sqlite");
    this.store = new DesktopStore(dbPath, dataRoot);
    this.proxy = new DmmSplitProxy(this.store.getSettings().proxy, this.core);
    this.cef = new CefProcessManager(opts.repoRoot);
    this.sync = new DesktopSyncService(this.store, this.cef);
    this.uiHtmlPath = resolve(import.meta.dir, "../ui/index.html");
  }

  async start(): Promise<{ uiUrl: string; port: number; proxyStats: SplitProxyStats }> {
    const settings = this.store.getSettings();
    if (this.opts.autoStartProxy !== false) {
      await this.syncProxyLifecycle(settings);
    }

    const port = this.opts.port ?? 18890;
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (req) => this.handleRequest(req),
    });

    const boundPort = this.server.port ?? port;
    return {
      uiUrl: `http://127.0.0.1:${boundPort}`,
      port: boundPort,
      proxyStats: this.proxy.getStats(),
    };
  }

  async stop(): Promise<void> {
    await this.cef.stopAll();
    await this.proxy.stop();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
    this.store.close();
    this.core.destroy();
  }

  private async syncProxyLifecycle(settings: DesktopSettings): Promise<void> {
    this.proxy.updateSettings(settings.proxy);
    const current = this.proxy.getStats();

    if (settings.proxy.enabled) {
      const portChanged =
        current.running &&
        settings.proxy.listenPort > 0 &&
        current.listenPort !== settings.proxy.listenPort;
      if (portChanged) {
        await this.proxy.stop();
      }
      if (!this.proxy.getStats().running) {
        try {
          await this.proxy.start();
        } catch {
          // Fallback to ephemeral port if configured port is already in use
          await this.proxy.start(0);
        }
      }
    } else if (current.running) {
      await this.proxy.stop();
    }
  }

  private buildState(sampleMemory: boolean): LauncherStateResponse {
    const settings = this.store.getSettings();
    const games = this.store.listGames();
    const seenDirs = new Map<string, number>();

    const enriched: EnrichedGame[] = games.map((g) => {
      const profileDir = this.store.resolveProfilePath(g.profileId);
      let sz = seenDirs.get(profileDir);
      if (sz === undefined) {
        const raw = Number(this.core.getProfileDirSize(profileDir));
        sz = raw > 0 ? raw : 0;
        seenDirs.set(profileDir, sz);
      }
      return {
        ...g,
        profileDir,
        profileSizeBytes: sz,
        running: this.cef.isRunning(g.id),
      };
    });

    let totalStorageBytes = 0;
    for (const sz of seenDirs.values()) totalStorageBytes += sz;

    const launcherRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));

    const profileIds = new Set<string>([
      "dmm-shared",
      "fanza-shared",
      settings.sync.defaultProfileId,
      ...games.map((g) => g.profileId),
    ]);

    return {
      coreVersion: NativeCore.version,
      bunVersion: Bun.version,
      launcherRssMb,
      cefBinaryReady: this.cef.resolveCefBinary() !== null,
      portableMode: this.opts.portableMode ?? true,
      dataRoot: this.store.dataRoot,
      resolvedProfilesRoot: this.store.getResolvedProfilesRoot(),
      resolvedScreenshotsDir: this.store.getResolvedScreenshotsDir(),
      settings,
      proxy: this.proxy.getStats(),
      games: enriched,
      profiles: [...profileIds].filter(Boolean),
      runningGames: this.cef.listRunning(sampleMemory),
      totalStorageBytes,
    };
  }

  private json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  private async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();

    try {
      if (method === "GET" && (path === "/" || path === "/index.html")) {
        // In dev mode, read from disk for live reload; in compiled binary, use embedded HTML.
        const html = existsSync(this.uiHtmlPath)
          ? readFileSync(this.uiHtmlPath, "utf8")
          : embeddedUiHtml;
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (method === "GET" && path === "/api/state") {
        const sampleMemory = url.searchParams.get("sampleMemory") !== "0";
        return this.json(this.buildState(sampleMemory));
      }

      if (method === "GET" && path === "/api/presets") {
        const existingIds = new Set(this.store.listGames().map((g) => g.id));
        const existingUrls = new Set(
          this.store.listGames().map((g) => g.playUrl.replace(/\/+$/, "").toLowerCase())
        );
        const presets = BUILTIN_GAME_PRESETS.map((p) => ({
          ...p,
          installed:
            existingIds.has(p.id) ||
            existingUrls.has(p.playUrl.replace(/\/+$/, "").toLowerCase()),
        }));
        return this.json({ presets });
      }

      if (method === "POST" && path === "/api/presets/import") {
        const body = (await req.json().catch(() => ({}))) as { ids?: string[] };
        const wantIds = Array.isArray(body.ids) && body.ids.length > 0 ? new Set(body.ids) : null;
        const existingIds = new Set(this.store.listGames().map((g) => g.id));
        const added: StoredGame[] = [];
        for (const p of BUILTIN_GAME_PRESETS) {
          if (wantIds && !wantIds.has(p.id)) continue;
          if (existingIds.has(p.id)) continue;
          added.push(
            this.store.upsertGame({
              id: p.id,
              title: p.title,
              platform: p.platform,
              playUrl: p.playUrl,
              viewport: p.viewport,
              profileId: p.profileId,
              mutedByDefault: p.mutedByDefault,
            })
          );
        }
        return this.json({ addedCount: added.length, added });
      }

      if (method === "POST" && path === "/api/games") {
        const body = (await req.json()) as {
          id?: string;
          title?: string;
          playUrl?: string;
          platform?: "dmm" | "fanza";
          coverUrl?: string;
          viewport?: { width: number; height: number };
          profileId?: string;
          customCss?: string;
          mutedByDefault?: boolean;
        };
        if (!body.title?.trim() || !body.playUrl?.trim()) {
          return this.json({ error: "title and playUrl are required" }, 400);
        }
        const saved = this.store.upsertGame({
          ...body,
          title: body.title,
          playUrl: body.playUrl,
        });
        return this.json({ game: saved }, 201);
      }

      const gameMatch = path.match(/^\/api\/games\/([^/]+)(?:\/(launch|stop|clear-cache))?$/);
      if (gameMatch) {
        const gameId = decodeURIComponent(gameMatch[1]!);
        const action = gameMatch[2];

        if (!action && method === "PUT") {
          const body = (await req.json()) as {
            title?: string;
            playUrl?: string;
            platform?: "dmm" | "fanza";
            coverUrl?: string;
            viewport?: { width: number; height: number };
            profileId?: string;
            customCss?: string;
            mutedByDefault?: boolean;
          };
          const existing = this.store.getGame(gameId);
          if (!existing) return this.json({ error: "Game not found" }, 404);
          const updated = this.store.upsertGame({
            ...existing,
            ...body,
            id: gameId,
            title: body.title ?? existing.title,
            playUrl: body.playUrl ?? existing.playUrl,
          });
          return this.json({ game: updated });
        }

        if (!action && method === "DELETE") {
          await this.cef.stopGame(gameId);
          const deleted = this.store.deleteGame(gameId);
          return deleted
            ? this.json({ deleted: true })
            : this.json({ error: "Game not found" }, 404);
        }

        if (action === "launch" && method === "POST") {
          const game = this.store.getGame(gameId);
          if (!game) return this.json({ error: "Game not found" }, 404);
          const settings = this.store.getSettings();
          await this.syncProxyLifecycle(settings);
          const profileDir = this.store.resolveProfilePath(game.profileId);
          const screenshotsDir = this.store.getResolvedScreenshotsDir();
          const running = this.cef.launchGame(
            game,
            profileDir,
            screenshotsDir,
            settings,
            this.proxy.getStats().listenUrl,
            (exitedGame) => {
              const latest = this.store.getSettings();
              if (!latest.sync.autoSyncOnExit || !latest.sync.passphrase.trim()) {
                return;
              }
              setTimeout(() => {
                void this.sync
                  .pushSync({ defaultProfileId: exitedGame.profileId })
                  .then((res) => {
                    console.log(
                      `[DGB AutoSync] Pushed ${res.cookiesCount} cookies & ${res.gamesCount} games after closing "${exitedGame.title}"`
                    );
                  })
                  .catch((err) => {
                    console.error(
                      `[DGB AutoSync] Failed after closing "${exitedGame.title}":`,
                      err instanceof Error ? err.message : String(err)
                    );
                  });
              }, 600);
            }
          );
          this.store.markGamePlayed(gameId);
          return this.json({ running });
        }

        if (action === "stop" && method === "POST") {
          const stopped = await this.cef.stopGame(gameId);
          return this.json({ stopped });
        }

        if (action === "clear-cache" && method === "POST") {
          const game = this.store.getGame(gameId);
          if (!game) return this.json({ error: "Game not found" }, 404);
          if (this.cef.isRunning(gameId)) {
            return this.json(
              { error: "Please close the running game window before clearing cache" },
              409
            );
          }
          const profileDir = this.store.resolveProfilePath(game.profileId);
          const reclaimed = Number(this.core.clearHttpCache(profileDir));
          const remaining = Number(this.core.getProfileDirSize(profileDir));
          return this.json({
            profileDir,
            reclaimedBytes: reclaimed > 0 ? reclaimed : 0,
            remainingBytes: remaining > 0 ? remaining : 0,
          });
        }
      }

      if (method === "PUT" && path === "/api/settings") {
        const patch = (await req.json()) as Partial<DesktopSettings>;
        const updated = this.store.saveSettings(patch);
        await this.syncProxyLifecycle(updated);
        return this.json({
          settings: updated,
          proxy: this.proxy.getStats(),
        });
      }

      if (method === "POST" && path === "/api/storage/migrate") {
        if (this.cef.listRunning(false).length > 0) {
          return this.json(
            { error: "请先关闭所有正在运行的游戏窗口，再迁移游戏资源目录。" },
            409
          );
        }
        const body = (await req.json()) as {
          targetProfilesDir?: string;
          removeSource?: boolean;
        };
        const rawTarget = body.targetProfilesDir?.trim();
        if (!rawTarget) {
          return this.json({ error: "请输入目标目录路径" }, 400);
        }
        const fromDir = this.store.getResolvedProfilesRoot();
        const toDir = this.store.resolveDataPath(rawTarget);
        if (fromDir === toDir) {
          return this.json({
            migratedBytes: 0,
            fromDir,
            toDir,
            unchanged: true,
          });
        }

        mkdirSync(toDir, { recursive: true });
        let migratedBytes = 0;
        if (existsSync(fromDir)) {
          const sz = Number(this.core.getProfileDirSize(fromDir));
          migratedBytes = sz > 0 ? sz : 0;
          cpSync(fromDir, toDir, { recursive: true, force: true });
          if (body.removeSource) {
            rmSync(fromDir, { recursive: true, force: true });
          }
        }

        this.store.saveSettings({ profilesRootDir: rawTarget });
        return this.json({
          migratedBytes,
          fromDir,
          toDir,
          storedPath: rawTarget,
        });
      }

      if (method === "POST" && path === "/api/cookies/export") {
        const body = (await req.json()) as {
          profileId?: string;
          includeValues?: boolean;
        };
        const profileId =
          body.profileId?.trim() || this.store.getSettings().sync.defaultProfileId;
        const cookies = await this.sync.exportCookies(profileId);
        return this.json({
          profileId,
          count: cookies.length,
          preview: maskCookiesForPreview(cookies),
          cookies: body.includeValues ? cookies : undefined,
        });
      }

      if (method === "POST" && path === "/api/cookies/import") {
        const body = (await req.json()) as {
          profileId?: string;
          cookies?: unknown;
        };
        const profileId =
          body.profileId?.trim() || this.store.getSettings().sync.defaultProfileId;
        const normalized = normalizeIncomingCookies(body.cookies);
        const importedCount = await this.sync.importCookies(profileId, normalized);
        return this.json({
          profileId,
          receivedCount: normalized.length,
          importedCount,
        });
      }

      if (method === "POST" && path === "/api/sync/push") {
        const body = (await req.json().catch(() => ({}))) as Partial<SyncSettings>;
        const result = await this.sync.pushSync(body);
        return this.json(result);
      }

      if (method === "POST" && path === "/api/sync/pull") {
        const body = (await req.json().catch(() => ({}))) as Partial<SyncSettings>;
        const result = await this.sync.pullSync(body);
        return this.json(result);
      }

      return this.json({ error: "Not found" }, 404);
    } catch (err) {
      return this.json(
        { error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }
}
