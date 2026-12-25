import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { DesktopLauncherServer } from "./server/launcher-server";

const ROOT = resolve(import.meta.dir, "../../..");

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  const port = Number(getArg("--port") ?? "18890");
  const shouldOpen = !process.argv.includes("--no-open");

  const launcher = new DesktopLauncherServer({
    repoRoot: ROOT,
    port,
  });

  const { uiUrl, proxyStats } = await launcher.start();
  const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  console.log(`\n🎮 DMMGameBrowser Desktop Launcher ready!`);
  console.log(`   UI Panel     : ${uiUrl}`);
  console.log(
    `   Split Proxy  : ${
      proxyStats.running
        ? `${proxyStats.listenUrl} -> ${proxyStats.upstreamUrl} (dmmOnly=${proxyStats.dmmOnly})`
        : "Disabled (toggle in Settings)"
    }`
  );
  console.log(`   Profiles Dir : ${launcher.store.getSettings().profilesRootDir}`);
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
