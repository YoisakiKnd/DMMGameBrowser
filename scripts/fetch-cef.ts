import { existsSync, mkdirSync, rmSync, renameSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");
const THIRD_PARTY = resolve(ROOT, "third_party");
const CEF_DIR = resolve(THIRD_PARTY, "cef");

const DEVOLUTIONS_CEF_RELEASE = "v158.0.7-6";
const DEVOLUTIONS_CEF_VERSION = "158.0.7";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function detectDevolutionsTarget(): string {
  if (process.platform === "darwin" && process.arch === "arm64") return "macos-arm64";
  if (process.platform === "darwin" && process.arch === "x64") return "macos-x64";
  if (process.platform === "win32" && process.arch === "x64") return "windows-x64";
  if (process.platform === "win32" && process.arch === "arm64") return "windows-arm64";
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  if (process.platform === "linux" && process.arch === "arm64") return "linux-arm64";
  throw new Error(`Unsupported platform: ${process.platform}/${process.arch}`);
}

function detectCefPlatform(): string {
  if (process.platform === "darwin" && process.arch === "arm64") return "macosarm64";
  if (process.platform === "darwin" && process.arch === "x64") return "macosx64";
  if (process.platform === "win32" && process.arch === "x64") return "windows64";
  if (process.platform === "win32" && process.arch === "arm64") return "windowsarm64";
  if (process.platform === "linux" && process.arch === "x64") return "linux64";
  if (process.platform === "linux" && process.arch === "arm64") return "linuxarm64";
  throw new Error(`Unsupported platform: ${process.platform}/${process.arch}`);
}

async function resolveDownloadTarget(): Promise<{
  downloadUrl: string;
  fileName: string;
  label: string;
}> {
  const customUrl = getArg("--custom-url") ?? process.env.DGB_CUSTOM_CEF_URL;
  if (customUrl) {
    const parsed = new URL(customUrl);
    const fileName = decodeURIComponent(basename(parsed.pathname)) || "custom-cef.tar.xz";
    return {
      downloadUrl: customUrl,
      fileName,
      label: `custom build (${fileName})`,
    };
  }

  // Default: Devolutions/cef-distro (CEF 158 minimal WITH proprietary H.264 / AAC / HEVC codecs!)
  // Official Spotify CEF builds omit H.264/AAC, causing Unity WebGL DMM/FANZA games (e.g.
  // Twinkle Star Knights) to fail media demuxing with DEMUXER_ERROR_NO_SUPPORTED_STREAMS.
  const useSpotify = process.argv.includes("--spotify") || process.env.DGB_CEF_SOURCE === "spotify";
  if (!useSpotify) {
    const target = detectDevolutionsTarget();
    const fileName = `cef-${DEVOLUTIONS_CEF_VERSION}-${target}.tar.xz`;
    const downloadUrl = `https://github.com/Devolutions/cef-distro/releases/download/${DEVOLUTIONS_CEF_RELEASE}/${fileName}`;
    return {
      downloadUrl,
      fileName,
      label: `CEF ${DEVOLUTIONS_CEF_VERSION} (${target}, H.264/AAC/HEVC proprietary codecs)`,
    };
  }

  const platform = detectCefPlatform();
  console.log(`[fetch-cef] Querying latest stable minimal CEF for ${platform}...`);

  const indexRes = await fetch("https://cef-builds.spotifycdn.com/index.json");
  if (!indexRes.ok) {
    throw new Error(`Failed to fetch CEF index: ${indexRes.status}`);
  }
  const index = (await indexRes.json()) as Record<
    string,
    {
      versions: Array<{
        cef_version: string;
        channel: string;
        files: Array<{ type: string; name: string; size: number; sha1: string }>;
      }>;
    }
  >;

  const entry = index[platform]?.versions.find(
    (v) => v.channel === "stable" && v.files.some((f) => f.type === "minimal")
  );
  if (!entry) {
    throw new Error(`No stable minimal CEF found for ${platform}`);
  }

  const file = entry.files.find((f) => f.type === "minimal")!;
  return {
    downloadUrl: `https://cef-builds.spotifycdn.com/${encodeURIComponent(file.name)}`,
    fileName: file.name,
    label: `${entry.cef_version} (${(file.size / 1024 / 1024).toFixed(1)} MB)`,
  };
}

async function main() {
  const force = process.argv.includes("--force") || Boolean(getArg("--custom-url"));
  if (existsSync(resolve(CEF_DIR, "CMakeLists.txt")) && !force) {
    console.log(`[fetch-cef] CEF already present at ${CEF_DIR} (pass --force to re-download)`);
    return;
  }

  const { downloadUrl, fileName, label } = await resolveDownloadTarget();
  mkdirSync(THIRD_PARTY, { recursive: true });
  const archivePath = resolve(THIRD_PARTY, fileName);

  console.log(`[fetch-cef] Downloading ${label}...`);
  const curl = spawnSync("curl", ["-fL", "--progress-bar", "-o", archivePath, downloadUrl], {
    stdio: "inherit",
  });
  if (curl.status !== 0) {
    throw new Error(`curl download failed with code ${curl.status}`);
  }

  console.log("[fetch-cef] Extracting archive...");
  const tmpExtractName = "_cef_extract_tmp";
  const tmpExtract = resolve(THIRD_PARTY, tmpExtractName);
  rmSync(tmpExtract, { recursive: true, force: true });
  mkdirSync(tmpExtract, { recursive: true });

  // Use relative filenames with cwd=THIRD_PARTY so GNU tar on Windows (Git Bash)
  // never misinterprets drive letters like "D:\..." as remote hostnames.
  const tar = spawnSync("tar", ["-xf", fileName, "-C", tmpExtractName], {
    stdio: "inherit",
    cwd: THIRD_PARTY,
  });
  if (tar.status !== 0) {
    throw new Error(`tar extraction failed with code ${tar.status}`);
  }

  const extractedDirs = readdirSync(tmpExtract);
  if (extractedDirs.length !== 1) {
    throw new Error(`Unexpected archive layout: ${extractedDirs.join(", ")}`);
  }

  rmSync(CEF_DIR, { recursive: true, force: true });
  renameSync(resolve(tmpExtract, extractedDirs[0]!), CEF_DIR);
  rmSync(tmpExtract, { recursive: true, force: true });
  rmSync(archivePath, { force: true });

  console.log(`[fetch-cef] Ready at ${CEF_DIR} (${label})`);
}

await main();
