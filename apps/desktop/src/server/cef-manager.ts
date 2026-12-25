import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { DesktopSettings, StoredGame } from "../store/db";
import { sampleProcessTree, type TreeMemorySnapshot } from "../memory-bench";

export interface RunningGameInfo {
  gameId: string;
  title: string;
  pid: number;
  startedAt: number;
  profileDir: string;
  memory: TreeMemorySnapshot | null;
}

interface ActiveProcess {
  gameId: string;
  title: string;
  child: ChildProcess;
  pid: number;
  startedAt: number;
  profileDir: string;
}

export class CefProcessManager {
  private readonly active = new Map<string, ActiveProcess>();

  constructor(private readonly repoRoot: string) {}

  resolveCefBinary(): string | null {
    const envPath = process.env.DGB_CEF_BIN_PATH;
    if (envPath && existsSync(envPath)) return envPath;

    const execDir = dirname(process.execPath);
    let candidates: string[];
    if (process.platform === "darwin") {
      candidates = [
        // Standalone packaged layout
        resolve(execDir, "runtime/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"),
        resolve(execDir, "DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"),
        resolve(execDir, "../Resources/runtime/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"),
        // Dev monorepo layout
        resolve(
          this.repoRoot,
          "build/packages/cef-engine/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"
        ),
        resolve(
          this.repoRoot,
          "build/packages/cef-engine/Release/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"
        ),
      ];
    } else if (process.platform === "win32") {
      candidates = [
        // Standalone packaged layout
        resolve(execDir, "runtime/DMMGameBrowser.exe"),
        resolve(execDir, "DMMGameBrowser.exe"),
        // Dev monorepo layout
        resolve(this.repoRoot, "build/packages/cef-engine/Release/DMMGameBrowser.exe"),
        resolve(this.repoRoot, "build/packages/cef-engine/Debug/DMMGameBrowser.exe"),
        resolve(this.repoRoot, "build/packages/cef-engine/DMMGameBrowser.exe"),
      ];
    } else {
      candidates = [
        // Standalone packaged layout
        resolve(execDir, "runtime/DMMGameBrowser"),
        resolve(execDir, "DMMGameBrowser"),
        // Dev monorepo layout
        resolve(this.repoRoot, "build/packages/cef-engine/Release/DMMGameBrowser"),
        resolve(this.repoRoot, "build/packages/cef-engine/Debug/DMMGameBrowser"),
        resolve(this.repoRoot, "build/packages/cef-engine/DMMGameBrowser"),
      ];
    }
    for (const p of candidates) {
      if (existsSync(p)) return p;
    }
    return null;
  }

  isRunning(gameId: string): boolean {
    return this.active.has(gameId);
  }

  launchGame(
    game: StoredGame,
    profileDir: string,
    screenshotsDir: string,
    settings: DesktopSettings,
    splitProxyUrl: string | null,
    onExit?: (game: StoredGame, profileDir: string) => void
  ): RunningGameInfo {
    const existing = this.active.get(game.id);
    if (existing) {
      return this.toInfo(existing, false);
    }

    const binPath = this.resolveCefBinary();
    if (!binPath) {
      throw new Error(
        'CEF Alloy binary not built yet. Run "bun run build:cef" first.'
      );
    }

    mkdirSync(profileDir, { recursive: true });
    if (screenshotsDir) {
      mkdirSync(screenshotsDir, { recursive: true });
    }

    const width = game.viewport?.width ?? 1280;
    const height = game.viewport?.height ?? 760;
    const args: string[] = [
      `--dgb-url=${game.playUrl}`,
      `--dgb-profile-dir=${profileDir}`,
      `--dgb-width=${width}`,
      `--dgb-height=${height}`,
      `--dgb-user-agent=${settings.memoryProfile.userAgent}`,
      `--dgb-max-cache-mb=${settings.memoryProfile.maxHttpCacheMb}`,
      `--dgb-v8-max-heap-mb=${settings.memoryProfile.v8MaxHeapMb ?? 1024}`,
      `--dgb-low-memory=${settings.lowMemoryByDefault ? "1" : "0"}`,
      `--dgb-strip-shell=${settings.stripShellByDefault ? "1" : "0"}`,
    ];

    if (screenshotsDir) {
      args.push(`--dgb-screenshots-dir=${screenshotsDir}`);
    }
    if (game.mutedByDefault) {
      args.push("--dgb-muted=1");
    }

    if (splitProxyUrl) {
      args.push(`--dgb-proxy=${splitProxyUrl}`);
    } else if (settings.proxy.enabled && settings.proxy.upstreamUrl.trim()) {
      args.push(`--dgb-proxy=${settings.proxy.upstreamUrl.trim()}`);
    }

    const child = spawn(binPath, args, {
      cwd: dirname(binPath),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const pid = child.pid;
    if (!pid) {
      throw new Error("Failed to spawn CEF Alloy process");
    }

    child.stdout?.on("data", (chunk) => {
      process.stdout.write(`[Game:${game.id}] ${chunk.toString()}`);
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      if (text.includes("[DGB-CEF]")) {
        process.stderr.write(`[Game:${game.id}] ${text}`);
      }
    });

    const entry: ActiveProcess = {
      gameId: game.id,
      title: game.title,
      child,
      pid,
      startedAt: Date.now(),
      profileDir,
    };
    this.active.set(game.id, entry);

    child.once("exit", () => {
      this.active.delete(game.id);
      if (onExit) onExit(game, profileDir);
    });

    return this.toInfo(entry, false);
  }

  async stopGame(gameId: string): Promise<boolean> {
    const entry = this.active.get(gameId);
    if (!entry) return false;

    const exited = new Promise<void>((resolveExit) => {
      entry.child.once("exit", () => resolveExit());
    });

    entry.child.kill("SIGTERM");
    const timeout = Bun.sleep(1500).then(() => {
      if (this.active.has(gameId)) {
        entry.child.kill("SIGKILL");
      }
    });

    await Promise.race([exited, timeout]);
    this.active.delete(gameId);
    return true;
  }

  async stopAll(): Promise<void> {
    const ids = [...this.active.keys()];
    await Promise.all(ids.map((id) => this.stopGame(id)));
  }

  listRunning(sampleMemory = true): RunningGameInfo[] {
    const out: RunningGameInfo[] = [];
    for (const entry of this.active.values()) {
      out.push(this.toInfo(entry, sampleMemory));
    }
    return out;
  }

  private toInfo(entry: ActiveProcess, sampleMemory: boolean): RunningGameInfo {
    let memory: TreeMemorySnapshot | null = null;
    if (sampleMemory) {
      try {
        memory = sampleProcessTree(entry.pid);
      } catch {
        memory = null;
      }
    }
    return {
      gameId: entry.gameId,
      title: entry.title,
      pid: entry.pid,
      startedAt: entry.startedAt,
      profileDir: entry.profileDir,
      memory,
    };
  }
}
