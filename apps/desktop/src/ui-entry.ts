import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { DesktopLauncherServer } from "./server/launcher-server";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function resolveDefaultDataRoot(devRepoRoot: string, isStandalone: boolean): string {
  const cliDir = getArg("--data-dir") ?? process.env.DGB_DATA_DIR;
  if (cliDir) return resolve(cliDir);

  const execDir = dirname(process.execPath);
  // Portable mode: if a `portable.txt` marker sits next to the binary, keep data right beside it.
  if (isStandalone && existsSync(resolve(execDir, "portable.txt"))) {
    return resolve(execDir, "data");
  }

  if (!isStandalone) {
    return resolve(devRepoRoot, ".dgb-data");
  }

  // Standard OS user application data directory (completely isolated from daily browsers)
  if (process.platform === "darwin") {
    return resolve(homedir(), "Library/Application Support/DMMGameBrowser");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? resolve(homedir(), "AppData/Local");
    return resolve(localAppData, "DMMGameBrowser");
  }
  const xdg = process.env.XDG_DATA_HOME ?? resolve(homedir(), ".local/share");
  return resolve(xdg, "DMMGameBrowser");
}

async function main() {
  const devRepoRoot = resolve(import.meta.dir, "../../..");
  const isStandalone = !existsSync(resolve(devRepoRoot, "CMakeLists.txt"));
  const dataRoot = resolveDefaultDataRoot(devRepoRoot, isStandalone);

  const port = Number(getArg("--port") ?? "18890");
  const shouldOpen = !process.argv.includes("--no-open");

  const launcher = new DesktopLauncherServer({
    repoRoot: devRepoRoot,
    dataRoot,
    port,
  });

  const { uiUrl, proxyStats } = await launcher.start();
  const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  console.log(`\n🎮 DMMGameBrowser Desktop Launcher ready! (${isStandalone ? "Standalone" : "Dev"})`);
  console.log(`   UI Panel     : ${uiUrl}`);
  console.log(
    `   Split Proxy  : ${
      proxyStats.running
        ? `${proxyStats.listenUrl} -> ${proxyStats.upstreamUrl} (dmmOnly=${proxyStats.dmmOnly})`
        : "Disabled (toggle in Settings)"
    }`
  );
  console.log(`   Data Root    : ${dataRoot}`);
  console.log(`   Profiles Dir : ${launcher.store.getSettings().profilesRootDir}`);
  console.log(`   CEF Runtime  : ${launcher.cef.resolveCefBinary() ?? "NOT FOUND"}`);
  console.log(`   Launcher RSS : ${rssMb} MB (zero CEF memory until a game starts)`);
  console.log(`   Press Ctrl+C to quit.\n`);

  if (shouldOpen) {
    const opener =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "cmd"
          : "xdg-open";
    const openArgs =
      process.platform === "win32" ? ["/c", "start", "", uiUrl] : [uiUrl];
    try {
      spawn(opener, openArgs, { stdio: "ignore", detached: true }).unref();
    } catch {
      // Ignore opener failure in headless shells
    }
  }

  const shutdown = async () => {
    console.log("\n[DGB Launcher] Shutting down...");
    await launcher.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

await main();
