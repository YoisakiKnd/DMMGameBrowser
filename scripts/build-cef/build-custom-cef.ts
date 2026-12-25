import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { totalmem } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "../..");
const GN_ARGS_FILE = resolve(import.meta.dir, "gn_args_minimal.txt");
const AUTOMATE_GIT_URL =
  "https://bitbucket.org/chromiumembedded/cef/raw/master/tools/automate/automate-git.py";
const DEPOT_TOOLS_REPO =
  "https://chromium.googlesource.com/chromium/tools/depot_tools.git";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

export function loadGnDefines(filePath = GN_ARGS_FILE): string[] {
  const raw = readFileSync(filePath, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

async function resolveLatestStableBranch(platformKey: string): Promise<{
  branch: string;
  cefVersion: string;
  chromiumVersion: string;
}> {
  const res = await fetch("https://cef-builds.spotifycdn.com/index.json");
  if (!res.ok) {
    throw new Error(`Failed to fetch Spotify CEF index: ${res.status}`);
  }
  const index = (await res.json()) as Record<
    string,
    { versions: Array<{ cef_version: string; chromium_version: string; channel: string }> }
  >;
  const stable = index[platformKey]?.versions.find((v) => v.channel === "stable");
  if (!stable) {
    throw new Error(`No stable CEF release found for ${platformKey}`);
  }
  // Chromium version is e.g. "156.0.8078.149" -> CEF branch is "8078"
  const parts = stable.chromium_version.split(".");
  const branch = parts[2];
  if (!branch || !/^\d+$/.test(branch)) {
    throw new Error(`Unable to parse CEF branch from Chromium version: ${stable.chromium_version}`);
  }
  return {
    branch,
    cefVersion: stable.cef_version,
    chromiumVersion: stable.chromium_version,
  };
}

function detectPlatformKey(arch: "arm64" | "x64"): string {
  if (process.platform === "darwin") return arch === "arm64" ? "macosarm64" : "macosx64";
  if (process.platform === "win32") return arch === "arm64" ? "windowsarm64" : "windows64";
  return arch === "arm64" ? "linuxarm64" : "linux64";
}

function runChecked(cmd: string, args: string[], env: Record<string, string | undefined>, cwd?: string) {
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    env,
    cwd,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function checkHostResources(workDir: string): {
  ramGb: number;
  freeDiskGb: number | null;
  warnings: string[];
} {
  const ramGb = Number((totalmem() / (1024 ** 3)).toFixed(1));
  let freeDiskGb: number | null = null;
  try {
    mkdirSync(workDir, { recursive: true });
    const fsStats = statfsSync(workDir);
    freeDiskGb = Number(((fsStats.bavail * fsStats.bsize) / (1024 ** 3)).toFixed(1));
  } catch {
    freeDiskGb = null;
  }

  const warnings: string[] = [];
  if (ramGb < 24) {
    warnings.push(
      `Host RAM is ${ramGb} GB (recommended >= 32 GB for Chromium linking; consider GitHub Actions / Larger Runner).`
    );
  }
  if (freeDiskGb !== null && freeDiskGb < 110) {
    warnings.push(
      `Free disk space at ${workDir} is ${freeDiskGb} GB (recommended >= 120 GB for Chromium + CEF checkout & build).`
    );
  }

  if (process.platform === "darwin") {
    const xcodeCheck = spawnSync("xcode-select", ["-p"], { encoding: "utf8" });
    const devDir = xcodeCheck.stdout.trim();
    if (!devDir.includes(".app/Contents/Developer")) {
      warnings.push(
        `xcode-select points to "${devDir}". Full Xcode.app is required to compile Chromium/CEF on macOS (run: sudo xcode-select -s /Applications/Xcode.app).`
      );
    }
  }

  return { ramGb, freeDiskGb, warnings };
}

function findMinimalArchive(distribDir: string): string | null {
  if (!existsSync(distribDir)) return null;
  const entries = readdirSync(distribDir);
  const match = entries.find(
    (name) =>
      name.includes("_minimal.") &&
      (name.endsWith(".tar.xz") || name.endsWith(".tar.bz2") || name.endsWith(".zip"))
  );
  return match ? join(distribDir, match) : null;
}

async function main() {
  const dryRun = hasFlag("--dry-run");
  const install = hasFlag("--install");
  const forceClean = hasFlag("--force-clean");
  const archArg = (getArg("--arch") ?? (process.arch === "arm64" ? "arm64" : "x64")) as
    | "arm64"
    | "x64";
  const platformKey = detectPlatformKey(archArg);
  const workDir = resolve(
    getArg("--work-dir") ?? join(ROOT, "third_party/cef-build-workspace")
  );
  const depotToolsDir = resolve(
    getArg("--depot-tools") ?? join(workDir, "depot_tools")
  );
  const automateScript = join(workDir, "automate-git.py");

  let branch = getArg("--branch") ?? "auto";
  let resolvedInfo = "";
  if (branch === "auto") {
    const latest = await resolveLatestStableBranch(platformKey);
    branch = latest.branch;
    resolvedInfo = ` (auto-resolved from ${latest.cefVersion})`;
  }

  const gnArgs = loadGnDefines();
  if (process.platform === "darwin") {
    // Ensure macOS SDK compatibility and arm64/x64 target alignment
    gnArgs.push(`target_cpu="${archArg}"`);
  }
  const gnDefinesStr = gnArgs.join(" ");

  const automateArgs: string[] = [
    automateScript,
    `--download-dir=${workDir}`,
    `--branch=${branch}`,
    "--minimal-distrib-only",
    "--no-debug-build",
    "--no-distrib-docs",
    "--force-build",
    "--force-distrib",
  ];
  if (archArg === "arm64") {
    automateArgs.push("--arm64-build");
  } else {
    automateArgs.push("--x64-build");
  }
  if (forceClean) {
    automateArgs.push("--force-clean");
  }

  const hostCheck = checkHostResources(workDir);

  console.log("=== DMMGameBrowser Custom Minimal CEF Builder ===");
  console.log(`Platform       : ${process.platform} (${platformKey}, arch=${archArg})`);
  console.log(`CEF Branch     : ${branch}${resolvedInfo}`);
  console.log(`Work Dir       : ${workDir}`);
  console.log(`Host Resources : RAM=${hostCheck.ramGb} GB, FreeDisk=${hostCheck.freeDiskGb ?? "?"} GB`);
  console.log(`GN_DEFINES     :\n  ${gnArgs.join("\n  ")}`);
  console.log(`\nCommand Preview:\n  python3 ${automateArgs.join(" ")}`);

  if (hostCheck.warnings.length > 0) {
    console.log("\nPreflight Warnings:");
    for (const w of hostCheck.warnings) {
      console.log(`  [!] ${w}`);
    }
  }

  if (dryRun) {
    console.log("\n[dry-run] Preflight complete. No download or compilation was executed.");
    return;
  }

  if (hostCheck.warnings.length > 0 && !hasFlag("--ignore-warnings")) {
    throw new Error(
      "Preflight warnings detected. Fix them or pass --ignore-warnings to proceed anyway."
    );
  }

  mkdirSync(workDir, { recursive: true });

  // 1. Ensure depot_tools
  if (!existsSync(depotToolsDir)) {
    console.log(`\n[1/4] Cloning depot_tools into ${depotToolsDir}...`);
    runChecked("git", ["clone", "--depth=1", DEPOT_TOOLS_REPO, depotToolsDir], process.env);
  }

  // 2. Download automate-git.py
  console.log(`\n[2/4] Downloading CEF automate-git.py...`);
  const scriptRes = await fetch(AUTOMATE_GIT_URL);
  if (!scriptRes.ok) {
    throw new Error(`Failed to download automate-git.py: ${scriptRes.status}`);
  }
  await Bun.write(automateScript, await scriptRes.text());

  // 3. Invoke automate-git.py with trimmed GN_DEFINES
  const pathSep = process.platform === "win32" ? ";" : ":";
  const buildEnv: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${depotToolsDir}${pathSep}${process.env.PATH ?? ""}`,
    CEF_USE_GN: "1",
    CEF_ARCHIVE_FORMAT: process.platform === "win32" ? "zip" : "tar.xz",
    GN_DEFINES: gnDefinesStr,
    DEPOT_TOOLS_UPDATE: "0",
  };

  console.log(`\n[3/4] Running CEF automate-git.py (this will take 1.5–4 hours on first run)...`);
  runChecked("python3", automateArgs, buildEnv, workDir);

  // 4. Locate produced minimal distribution archive
  const distribDir = join(workDir, "chromium/src/cef/binary_distrib");
  const archive = findMinimalArchive(distribDir);
  if (!archive) {
    throw new Error(`Build finished, but no minimal archive found in ${distribDir}`);
  }
  console.log(`\n[4/4] Custom minimal CEF archive ready:\n  ${archive}`);

  if (install) {
    const cefDir = join(ROOT, "third_party/cef");
    const tmpExtract = join(ROOT, "third_party/_custom_cef_install");
    rmSync(tmpExtract, { recursive: true, force: true });
    mkdirSync(tmpExtract, { recursive: true });
    runChecked("tar", ["-xf", archive, "-C", tmpExtract], process.env);
    const extracted = readdirSync(tmpExtract);
    if (extracted.length !== 1) {
      throw new Error(`Unexpected archive layout: ${extracted.join(", ")}`);
    }
    rmSync(cefDir, { recursive: true, force: true });
    renameSync(join(tmpExtract, extracted[0]!), cefDir);
    rmSync(tmpExtract, { recursive: true, force: true });
    console.log(`[install] Replaced ${cefDir} with your custom minimal CEF!`);
    console.log(`Next step: run "bun run build:cef" to relink DMMGameBrowser.app.`);
  }
}

if (import.meta.main) {
  await main();
}
