import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { resolve } from "node:path";
import embeddedUiHtml from "../ui/index.html" with { type: "text" };
import embeddedChromeHtml from "../ui/chrome.html" with { type: "text" };
import embeddedIconPngPath from "../../../../assets/icon-96.png" with { type: "file" };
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
import { CefShellBridge, type ShellState } from "./shell-bridge";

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
  public readonly shell: CefShellBridge;

  private server: ReturnType<typeof Bun.serve> | null = null;
  private readonly uiHtmlPath: string;
  private readonly chromeHtmlPath: string;
  private readonly sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();

  constructor(private readonly opts: LauncherServerOptions) {
    this.core = new NativeCore();
    const dataRoot = opts.dataRoot ?? resolve(opts.repoRoot, ".dgb-data");
    const dbPath = opts.dbPath ?? resolve(dataRoot, "dgb.sqlite");
    this.store = new DesktopStore(dbPath, dataRoot);
    this.proxy = new DmmSplitProxy(this.store.getSettings().proxy, this.core);
    this.cef = new CefProcessManager(opts.repoRoot);
    this.sync = new DesktopSyncService(this.store, this.cef);
    this.shell = new CefShellBridge();
    const savedTheme = this.store.getSettings().theme;
    if (savedTheme === "light" || savedTheme === "dark") {
      this.shell.setTheme(savedTheme);
    }
    this.uiHtmlPath = resolve(import.meta.dir, "../ui/index.html");
    this.chromeHtmlPath = resolve(import.meta.dir, "../ui/chrome.html");

    this.shell.subscribe((state) => {
      this.broadcastSse({ type: "shell_state", state });
    });
    this.shell.onViewJump((view) => {
      this.broadcastSse({ type: "jump_view", view });
    });
    this.shell.onTabClosed((tabId) => {
      const game = this.store.getGame(tabId);
      if (!game) return;
      const latest = this.store.getSettings();
      if (!latest.sync.autoSyncOnExit || !latest.sync.passphrase.trim()) return;
      setTimeout(() => {
        void this.sync
          .pushSync({ defaultProfileId: game.profileId })
          .then((res) => {
            console.log(
              `[DGB AutoSync] Pushed ${res.cookiesCount} cookies & ${res.gamesCount} games after closing tab "${game.title}"`
            );
          })
          .catch((err) => {
            console.error(
              `[DGB AutoSync] Failed after closing tab "${game.title}":`,
              err instanceof Error ? err.message : String(err)
            );
          });
      }, 600);
    });
  }

  attachShellProcess(child: ChildProcess, onExit?: () => void): void {
    this.shell.attach(child, onExit);
  }

  private broadcastSse(payload: Record<string, unknown>): void {
    const encoded = new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
    for (const ctrl of this.sseControllers) {
      try {
        ctrl.enqueue(encoded);
      } catch {
        this.sseControllers.delete(ctrl);
      }
    }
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

    // Hot-update unified CEF shell proxy across all open tabs with zero restart
    if (this.shell.isAttached()) {
      const nextUrl = this.proxy.getStats().listenUrl ?? "";
      this.shell.setProxy(nextUrl);
    }
  }

  private isGameRunningAnywhere(gameId: string): boolean {
    if (this.cef.isRunning(gameId)) return true;
    if (this.shell.isAttached()) {
      return this.shell.getState(false).tabs.some((t) => !t.isLibrary && t.tabId === gameId);
    }
    return false;
  }

  private buildState(sampleMemory: boolean): LauncherStateResponse {
    const settings = this.store.getSettings();
    const games = this.store.listGames();
    const seenDirs = new Map<string, number>();

    const shellState: ShellState | null = this.shell.isAttached()
      ? this.shell.getState(sampleMemory)
      : null;
    const shellGameTabs = shellState
      ? shellState.tabs.filter((t) => !t.isLibrary)
      : [];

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
        running:
          this.cef.isRunning(g.id) ||
          shellGameTabs.some((t) => t.tabId === g.id),
      };
    });

    const runningGames: RunningGameInfo[] = this.cef.listRunning(sampleMemory);
    if (shellState && shellGameTabs.length > 0 && shellState.pid) {
      for (let i = 0; i < shellGameTabs.length; i++) {
        const t = shellGameTabs[i]!;
        const game = this.store.getGame(t.tabId);
        runningGames.push({
          gameId: t.tabId,
          title: t.title,
          pid: shellState.pid,
          startedAt: Date.now(),
          profileDir: game ? this.store.resolveProfilePath(game.profileId) : "",
          // Report shared CEF shell memory once on the first game tab so totals aren't double-counted
          memory: i === 0 ? shellState.memory : null,
        });
      }
    }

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
      runningGames,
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

  private async detectLocalProxies(): Promise<
    Array<{ url: string; label: string; port: number }>
  > {
    const candidates = [
      { port: 7897, scheme: "http", label: "Clash Verge / Mihomo" },
      { port: 7890, scheme: "http", label: "Clash / Mihomo" },
      { port: 7891, scheme: "socks5", label: "Clash SOCKS5" },
      { port: 10809, scheme: "http", label: "v2rayN HTTP" },
      { port: 10808, scheme: "socks5", label: "v2rayN SOCKS5" },
      { port: 20171, scheme: "http", label: "v2rayA / Sing-box" },
      { port: 6152, scheme: "http", label: "Surge HTTP" },
      { port: 8889, scheme: "http", label: "本地 HTTP 代理" },
      { port: 1080, scheme: "socks5", label: "本地 SOCKS5 代理" },
    ];
    const probe = (c: (typeof candidates)[number]) =>
      new Promise<{ url: string; label: string; port: number } | null>((resolveProbe) => {
        const sock = net.createConnection({ host: "127.0.0.1", port: c.port });
        const done = (ok: boolean) => {
          sock.removeAllListeners();
          sock.destroy();
          resolveProbe(
            ok ? { url: `${c.scheme}://127.0.0.1:${c.port}`, label: c.label, port: c.port } : null
          );
        };
        sock.setTimeout(220);
        sock.once("connect", () => done(true));
        sock.once("timeout", () => done(false));
        sock.once("error", () => done(false));
      });
    return (await Promise.all(candidates.map(probe))).filter(
      (x): x is NonNullable<typeof x> => x !== null
    );
  }

  private async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();

    try {
      if (method === "GET" && path === "/icon.png") {
        const iconFile = Bun.file(embeddedIconPngPath);
        return new Response(iconFile, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
          },
        });
      }

      if (method === "GET" && (path === "/" || path === "/index.html")) {
        // In dev mode, read from disk for live reload; in compiled binary, use embedded HTML.
        const html = existsSync(this.uiHtmlPath)
          ? readFileSync(this.uiHtmlPath, "utf8")
          : embeddedUiHtml;
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (method === "GET" && path === "/chrome") {
        const html = existsSync(this.chromeHtmlPath)
          ? readFileSync(this.chromeHtmlPath, "utf8")
          : embeddedChromeHtml;
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (method === "GET" && path === "/api/shell/state") {
        const sampleMemory = url.searchParams.get("sampleMemory") !== "0";
        return this.json(this.shell.getState(sampleMemory));
      }

      if (method === "GET" && path === "/api/shell/events") {
        let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            ctrlRef = controller;
            this.sseControllers.add(controller);
            const init = `data: ${JSON.stringify({ type: "shell_state", state: this.shell.getState(false) })}\n\n`;
            controller.enqueue(new TextEncoder().encode(init));
          },
          cancel: () => {
            if (ctrlRef) this.sseControllers.delete(ctrlRef);
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          },
        });
      }

      if (method === "POST" && path === "/api/shell/cmd") {
        const body = (await req.json()) as {
          cmd?: string;
          tabId?: string;
          action?: string;
          view?: string;
        };
        if (body.cmd === "activate_tab" && body.tabId) {
          this.shell.activateTab(body.tabId);
        } else if (body.cmd === "close_tab" && body.tabId) {
          this.shell.closeTab(body.tabId);
        } else if (body.cmd === "tab_action" && body.action) {
          this.shell.tabAction(body.tabId ?? "", body.action);
        } else if (body.cmd === "toggle_sidebar") {
          this.shell.toggleSidebar();
        } else if (body.cmd === "jump_view" && body.view) {
          this.shell.requestLibraryViewJump(body.view);
        }
        return this.json({ ok: true });
      }

      if (method === "POST" && path === "/api/shell/quick-proxy") {
        const cur = this.store.getSettings();
        const nextEnabled = !cur.proxy.enabled;
        let nextUpstream = cur.proxy.upstreamUrl.trim();
        let autoDetectedLabel: string | undefined;

        if (nextEnabled) {
          const detected = await this.detectLocalProxies();
          if (!nextUpstream) {
            if (detected.length === 0) {
              this.shell.requestLibraryViewJump("settings");
              return this.json({ enabled: false, needConfig: true });
            }
            nextUpstream = detected[0]!.url;
            autoDetectedLabel = detected[0]!.label;
          } else if (detected.length > 0 && !detected.some((d) => d.url === nextUpstream)) {
            if (nextUpstream === "http://127.0.0.1:7890") {
              nextUpstream = detected[0]!.url;
              autoDetectedLabel = detected[0]!.label;
            }
          }
        }

        const updated = this.store.saveSettings({
          proxy: { ...cur.proxy, enabled: nextEnabled, upstreamUrl: nextUpstream },
        });
        await this.syncProxyLifecycle(updated);
        return this.json({
          enabled: nextEnabled,
          upstreamUrl: nextUpstream,
          autoDetectedLabel,
          proxy: this.proxy.getStats(),
        });
      }

      if (method === "POST" && path === "/api/shell/theme") {
        const body = (await req.json()) as { theme?: string };
        const theme = body.theme === "light" ? "light" : "dark";
        this.store.saveSettings({ theme });
        this.shell.setTheme(theme);
        return this.json({ theme });
      }

      if (method === "GET" && path === "/api/update-check") {
        const currentVersion = "v1.0.0";
        const res = await fetch(
          "https://api.github.com/repos/YoisakiKnd/DMMGameBrowser/releases/latest",
          {
            headers: {
              Accept: "application/vnd.github+json",
              "User-Agent": "DMMGameBrowser/1.0.0",
            },
          }
        );
        if (!res.ok) {
          return this.json({ currentVersion, latestVersion: currentVersion, hasUpdate: false });
        }
        const data = (await res.json()) as { tag_name?: string; html_url?: string };
        const latestVersion = data.tag_name ?? currentVersion;
        return this.json({
          currentVersion,
          latestVersion,
          hasUpdate: latestVersion !== currentVersion,
          releaseUrl:
            data.html_url ?? "https://github.com/YoisakiKnd/DMMGameBrowser/releases",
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
        if (added.length > 0) {
          this.broadcastSse({ type: "games_changed" });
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
        this.broadcastSse({ type: "games_changed" });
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
          if (this.shell.isAttached()) {
            this.shell.closeTab(gameId);
          }
          await this.cef.stopGame(gameId);
          const deleted = this.store.deleteGame(gameId);
          this.broadcastSse({ type: "games_changed" });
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

          // In unified multi-tab CEF shell mode, open/activate the game as a tab inside the single window!
          if (this.shell.isAttached()) {
            this.shell.openTab({
              tabId: game.id,
              title: game.title,
              url: game.playUrl,
              platform: game.platform,
              profileDir,
              width: game.viewport?.width ?? 1200,
              height: game.viewport?.height ?? 720,
              muted: Boolean(game.mutedByDefault),
              stripShell: Boolean(settings.stripShellByDefault),
            });
            this.store.markGamePlayed(gameId);
            return this.json({
              running: {
                gameId: game.id,
                title: game.title,
                pid: this.shell.getState(false).pid ?? 0,
                startedAt: Date.now(),
                profileDir,
                memory: null,
              },
              shellTab: true,
            });
          }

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
          if (this.shell.isAttached()) {
            this.shell.closeTab(gameId);
            return this.json({ stopped: true });
          }
          const stopped = await this.cef.stopGame(gameId);
          return this.json({ stopped });
        }

        if (action === "clear-cache" && method === "POST") {
          const game = this.store.getGame(gameId);
          if (!game) return this.json({ error: "Game not found" }, 404);
          if (this.isGameRunningAnywhere(gameId)) {
            return this.json(
              { error: "Please close the running game tab/window before clearing cache" },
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

      if (method === "GET" && path === "/api/proxy/detect") {
        const detected = await this.detectLocalProxies();
        return this.json({ detected });
      }

      if (method === "POST" && path === "/api/screenshots/open") {
        const dir = this.store.getResolvedScreenshotsDir();
        mkdirSync(dir, { recursive: true });
        if (process.platform === "darwin") {
          spawn("open", [dir], { detached: true, stdio: "ignore" }).unref();
        } else if (process.platform === "win32") {
          spawn("explorer", [dir], { detached: true, stdio: "ignore" }).unref();
        } else {
          spawn("xdg-open", [dir], { detached: true, stdio: "ignore" }).unref();
        }
        return this.json({ opened: true, dir });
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
