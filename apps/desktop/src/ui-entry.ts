import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { DesktopLauncherServer } from "./server/launcher-server";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function isDirectoryWritable(dir: string): boolean {
  const probe = resolve(dir, `.dgb-write-probe-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, "1");
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultDataRoot(
  devRepoRoot: string,
  isStandalone: boolean
): { dataRoot: string; portableMode: boolean } {
  const cliDir = getArg("--data-dir") ?? process.env.DGB_DATA_DIR;
  if (cliDir) return { dataRoot: resolve(cliDir), portableMode: false };

  if (!isStandalone) {
    return { dataRoot: resolve(devRepoRoot, ".dgb-data"), portableMode: true };
  }

  // Standalone builds default to PORTABLE MODE (<app-dir>/data) whenever writable:
  // zero bytes written to C:\Users\...\AppData, and moving the folder to another
  // drive or USB stick preserves all games, caches, and cookies seamlessly.
  // Exception: macOS .app installed into /Applications (e.g. via Homebrew Cask)
  // uses ~/Library/Application Support/DMMGameBrowser so `brew upgrade` keeps all data!
  const execDir = dirname(process.execPath);
  const insideMacApp =
    process.platform === "darwin" &&
    execDir.endsWith(".app/Contents/MacOS");
  if (insideMacApp) {
    const appBundleDir = resolve(execDir, "../..");
    const inSystemApplications =
      appBundleDir.startsWith("/Applications/") ||
      appBundleDir.startsWith(resolve(homedir(), "Applications") + "/");
    if (inSystemApplications) {
      return {
        dataRoot: resolve(homedir(), "Library/Application Support/DMMGameBrowser"),
        portableMode: false,
      };
    }
    const besideAppData = resolve(dirname(appBundleDir), "data");
    if (isDirectoryWritable(besideAppData)) {
      return { dataRoot: besideAppData, portableMode: true };
    }
  } else {
    const portableDir = resolve(execDir, "data");
    if (isDirectoryWritable(portableDir)) {
      return { dataRoot: portableDir, portableMode: true };
    }
  }

  // Fallback only if installed into a read-only location (e.g. Program Files / read-only DMG)
  if (process.platform === "darwin") {
    return {
      dataRoot: resolve(homedir(), "Library/Application Support/DMMGameBrowser"),
      portableMode: false,
    };
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? resolve(homedir(), "AppData/Local");
    return {
      dataRoot: resolve(localAppData, "DMMGameBrowser"),
      portableMode: false,
    };
  }
  const xdg = process.env.XDG_DATA_HOME ?? resolve(homedir(), ".local/share");
  return {
    dataRoot: resolve(xdg, "DMMGameBrowser"),
    portableMode: false,
  };
}

function openExternalBrowser(url: string): void {
  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const openArgs =
    process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(opener, openArgs, { stdio: "ignore", detached: true }).unref();
  } catch {
    // Ignore opener errors in headless environments
  }
}

async function main() {
  const devRepoRoot = resolve(import.meta.dir, "../../..");
  const isStandalone = !existsSync(resolve(devRepoRoot, "CMakeLists.txt"));
  const { dataRoot, portableMode } = resolveDefaultDataRoot(devRepoRoot, isStandalone);

  const requestedPort = Number(getArg("--port") ?? "18890");
  const noOpen = process.argv.includes("--no-open");
  const preferExternalBrowser = process.argv.includes("--browser");

  const launcher = new DesktopLauncherServer({
    repoRoot: devRepoRoot,
    dataRoot,
    portableMode,
    port: requestedPort,
  });

  // Fallback to an ephemeral free port if 18890 is already taken
  let started;
  try {
    started = await launcher.start();
  } catch {
    const fallbackLauncher = new DesktopLauncherServer({
      repoRoot: devRepoRoot,
      dataRoot,
      portableMode,
      port: 0,
    });
    started = await fallbackLauncher.start();
    await runWithServer(fallbackLauncher, started, dataRoot, portableMode, isStandalone, noOpen, preferExternalBrowser);
    return;
  }

  await runWithServer(launcher, started, dataRoot, portableMode, isStandalone, noOpen, preferExternalBrowser);
}

async function runWithServer(
  launcher: DesktopLauncherServer,
  started: { uiUrl: string; port: number; proxyStats: { running: boolean; listenUrl: string | null; upstreamUrl: string; dmmOnly: boolean } },
  dataRoot: string,
  portableMode: boolean,
  isStandalone: boolean,
  noOpen: boolean,
  preferExternalBrowser: boolean
) {
  const { uiUrl, proxyStats } = started;
  const cefBin = launcher.cef.resolveCefBinary();
  const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  console.log(
    `\n🎮 DMMGameBrowser Desktop Launcher ready! (${isStandalone ? "Standalone" : "Dev"}, ${portableMode ? "Portable ./data" : "UserData"})`
  );
  console.log(`   UI Panel     : ${uiUrl}`);
  console.log(
    `   Split Proxy  : ${
      proxyStats.running
        ? `${proxyStats.listenUrl} -> ${proxyStats.upstreamUrl} (dmmOnly=${proxyStats.dmmOnly})`
        : "Disabled (toggle in Settings)"
    }`
  );
  console.log(`   Data Root    : ${dataRoot}`);
  console.log(`   Profiles Dir : ${launcher.store.getResolvedProfilesRoot()}`);
  console.log(`   CEF Runtime  : ${cefBin ?? "NOT FOUND"}`);
  console.log(`   Launcher RSS : ${rssMb} MB`);

  let uiWindowChild: ChildProcess | null = null;
  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\n[DGB Launcher] Shutting down...");
    if (launcher.shell.isAttached()) {
      launcher.shell.quit();
    }
    if (uiWindowChild && !uiWindowChild.killed && uiWindowChild.exitCode === null) {
      // Wait up to 2s for CEF to finish closing browsers & CefShutdown() cleanly
      // so macOS never pops up an "unexpectedly quit" crash dialog on Ctrl+C.
      await new Promise<void>((resolveWait) => {
        const timer = setTimeout(() => {
          if (uiWindowChild && uiWindowChild.exitCode === null) {
            uiWindowChild.kill("SIGTERM");
          }
          resolveWait();
        }, 2000);
        uiWindowChild!.once("exit", () => {
          clearTimeout(timer);
          resolveWait();
        });
      });
    }
    await launcher.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  if (!noOpen) {
    if (!preferExternalBrowser && cefBin) {
      // Launch the unified single-window multi-tab CEF Alloy shell!
      // CEF Chrome Runtime strictly requires every CefRequestContext cache_path to be
      // a direct 1-level child of CefSettings.root_cache_path, so root_cache_path MUST
      // be profilesRoot (e.g. .dgb-data/profiles -> children dmm-shared, fanza-shared, .ui-shell).
      const profilesRoot = launcher.store.getResolvedProfilesRoot();
      const screenshotsDir = launcher.store.getResolvedScreenshotsDir();
      const settings = launcher.store.getSettings();
      const rootCacheDir = profilesRoot;
      const uiShellCacheDir = resolve(profilesRoot, ".ui-shell");
      mkdirSync(profilesRoot, { recursive: true });
      mkdirSync(uiShellCacheDir, { recursive: true });
      mkdirSync(screenshotsDir, { recursive: true });

      const prewarmList = [resolve(profilesRoot, "dmm-shared")];
      if (existsSync(resolve(profilesRoot, "fanza-shared"))) {
        prewarmList.push(resolve(profilesRoot, "fanza-shared"));
      }

      const shellArgs = [
        "--dgb-shell-mode=1",
        `--dgb-url=${uiUrl}`,
        `--dgb-chrome-url=${uiUrl}/chrome`,
        `--dgb-root-cache-dir=${rootCacheDir}`,
        `--dgb-prewarm-profiles=${prewarmList.join(",")}`,
        `--dgb-profile-dir=${uiShellCacheDir}`,
        `--dgb-screenshots-dir=${screenshotsDir}`,
        `--dgb-user-agent=${settings.memoryProfile.userAgent}`,
        `--dgb-max-cache-mb=${settings.memoryProfile.maxHttpCacheMb}`,
        `--dgb-v8-max-heap-mb=${settings.memoryProfile.v8MaxHeapMb ?? 1024}`,
        `--dgb-low-memory=${settings.lowMemoryByDefault ? "1" : "0"}`,
        `--dgb-strip-shell=${settings.stripShellByDefault ? "1" : "0"}`,
        "--dgb-width=1280",
        "--dgb-height=760",
      ];
      if (proxyStats.listenUrl) {
        shellArgs.push(`--dgb-proxy=${proxyStats.listenUrl}`);
      }

      console.log(`   Window Mode  : Unified Multi-Tab CEF Alloy Shell (close window to quit)\n`);
      uiWindowChild = spawn(cefBin, shellArgs, {
        cwd: dirname(cefBin),
        stdio: ["pipe", "pipe", "pipe"],
      });
      launcher.attachShellProcess(uiWindowChild, () => {
        void shutdown();
      });
    } else {
      console.log(`   Window Mode  : External Browser (pass default without --browser for native window)\n`);
      openExternalBrowser(uiUrl);
    }
  }
}

await main();
