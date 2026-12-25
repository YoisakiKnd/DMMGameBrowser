import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { DEFAULT_MEMORY_PROFILE } from "@dgb/shared-ts";
import { formatSnapshot, sampleProcessTree } from "./memory-bench";

const ROOT = resolve(import.meta.dir, "../../..");

function resolveCefAppBinary(): string {
  const candidates =
    process.platform === "darwin"
      ? [
          resolve(
            ROOT,
            "build/packages/cef-engine/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"
          ),
          resolve(
            ROOT,
            "build/packages/cef-engine/Release/DMMGameBrowser.app/Contents/MacOS/DMMGameBrowser"
          ),
        ]
      : process.platform === "win32"
        ? [
            resolve(ROOT, "build/packages/cef-engine/Release/DMMGameBrowser.exe"),
            resolve(ROOT, "build/packages/cef-engine/Debug/DMMGameBrowser.exe"),
            resolve(ROOT, "build/packages/cef-engine/DMMGameBrowser.exe"),
          ]
        : [
            resolve(ROOT, "build/packages/cef-engine/Release/DMMGameBrowser"),
            resolve(ROOT, "build/packages/cef-engine/Debug/DMMGameBrowser"),
            resolve(ROOT, "build/packages/cef-engine/DMMGameBrowser"),
          ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    `CEF Alloy binary not found. Run "bun run build:cef" first. Checked:\n${candidates.join("\n")}`
  );
}

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  const url = getArg("--url") ?? "https://games.dmm.com/";
  const profileDir = resolve(
    getArg("--profile") ?? resolve(ROOT, ".dgb-data/profiles/default")
  );
  const proxy = getArg("--proxy");
  const width = getArg("--width") ?? "1280";
  const height = getArg("--height") ?? "760";
  const stripShell = !process.argv.includes("--no-strip");
  const lowMemory = !process.argv.includes("--no-low-memory");
  const benchmarkSeconds = Number(getArg("--benchmark-seconds") ?? "0");

  mkdirSync(profileDir, { recursive: true });
  const binPath = resolveCefAppBinary();

  const args: string[] = [
    `--dgb-url=${url}`,
    `--dgb-profile-dir=${profileDir}`,
    `--dgb-width=${width}`,
    `--dgb-height=${height}`,
    `--dgb-user-agent=${DEFAULT_MEMORY_PROFILE.userAgent}`,
    `--dgb-max-cache-mb=${DEFAULT_MEMORY_PROFILE.maxHttpCacheMb}`,
    `--dgb-v8-max-heap-mb=${DEFAULT_MEMORY_PROFILE.v8MaxHeapMb ?? 1024}`,
  ];
  if (stripShell) args.push("--dgb-strip-shell=1");
  else args.push("--dgb-strip-shell=0");

  if (lowMemory) args.push("--dgb-low-memory=1");
  else args.push("--dgb-low-memory=0");

  if (proxy) args.push(`--dgb-proxy=${proxy}`);

  console.log(`[DGB Launcher] Starting CEF Alloy browser:`);
  console.log(`  URL        : ${url}`);
  console.log(`  Profile Dir: ${profileDir}`);
  console.log(`  Mode       : lowMemory=${lowMemory}, stripShell=${stripShell}`);
  if (proxy) console.log(`  Proxy      : ${proxy}`);

  const child = spawn(binPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk) => {
    const text = chunk.toString();
    // Filter noisy Chromium stderr spam unless verbose
    if (process.argv.includes("--verbose") || text.includes("[DGB-CEF]")) {
      process.stderr.write(text);
    }
  });

  const pid = child.pid;
  if (!pid) {
    throw new Error("Failed to spawn CEF Alloy process");
  }

  let closed = false;
  child.on("exit", (code, signal) => {
    closed = true;
    console.log(`\n[DGB Launcher] CEF Alloy exited (code=${code}, signal=${signal})`);
  });

  if (benchmarkSeconds > 0) {
    const start = Date.now();
    while (!closed && Date.now() - start < benchmarkSeconds * 1000) {
      await Bun.sleep(2500);
      if (closed) break;
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      const snap = sampleProcessTree(pid);
      console.log(`\n[Memory @ ${elapsed}s] ${formatSnapshot(snap)}`);
    }
    if (!closed) {
      console.log("\n[DGB Launcher] Benchmark complete, terminating CEF Alloy...");
      child.kill("SIGTERM");
      await Bun.sleep(1000);
      if (!closed) child.kill("SIGKILL");
      await Bun.sleep(300);
    }
    process.exit(0);
  } else {
    // Interactive mode: periodically print memory every 10s until user closes window
    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      const snap = sampleProcessTree(pid);
      console.log(`\n[Memory] ${formatSnapshot(snap)}`);
    }, 10_000);

    await new Promise<void>((resolveExit) => {
      child.once("exit", () => {
        clearInterval(timer);
        resolveExit();
      });
    });
  }
}

await main();
