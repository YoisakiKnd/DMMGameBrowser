import { dlopen, FFIType, suffix, type Pointer } from "bun:ffi";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

function cstr(value: string): Buffer {
  return Buffer.from(`${value}\0`, "utf8");
}

function resolveCoreLibPath(): string {
  const envPath = process.env.DGB_CORE_LIB_PATH;
  if (envPath && existsSync(envPath)) return envPath;

  const filenames =
    process.platform === "win32"
      ? [`dgb_core.${suffix}`, `libdgb_core.${suffix}`]
      : [`libdgb_core.${suffix}`];

  const execDir = dirname(process.execPath);
  const baseDirs = [
    // Standalone packaged binary layout (sibling of dgb-launcher / .exe)
    execDir,
    resolve(execDir, "lib"),
    resolve(execDir, "../lib"),
    resolve(execDir, "../Frameworks"),
    // Dev monorepo layout
    resolve(import.meta.dir, "../../../../build/packages/core-cpp"),
    resolve(import.meta.dir, "../../../../build/packages/core-cpp/Release"),
    resolve(import.meta.dir, "../../../../build/packages/core-cpp/Debug"),
  ];

  const candidates: string[] = [];
  for (const dir of baseDirs) {
    for (const filename of filenames) {
      candidates.push(resolve(dir, filename));
    }
  }

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }

  throw new Error(
    `Could not locate ${filenames[0]}. Run "bun run build:cpp" first. Checked:\n${candidates.join("\n")}`
  );
}

const libPath = resolveCoreLibPath();

const lib = dlopen(libPath, {
  dgb_version: {
    args: [],
    returns: FFIType.cstring,
  },
  dgb_engine_create: {
    args: [],
    returns: FFIType.ptr,
  },
  dgb_engine_destroy: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
  dgb_add_block_domain: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.bool,
  },
  dgb_should_block_url: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.bool,
  },
  dgb_is_syncable_cookie_domain: {
    args: [FFIType.ptr],
    returns: FFIType.bool,
  },
  dgb_get_profile_dir_size: {
    args: [FFIType.ptr],
    returns: FFIType.i64,
  },
  dgb_clear_http_cache: {
    args: [FFIType.ptr],
    returns: FFIType.i64,
  },
  dgb_get_process_tree_rss_kb: {
    args: [FFIType.i64, FFIType.ptr],
    returns: FFIType.i64,
  },
});

export class NativeCore {
  private handle: Pointer | null;

  constructor() {
    const ptr = lib.symbols.dgb_engine_create();
    if (!ptr) {
      throw new Error("Failed to initialize native DgbEngine");
    }
    this.handle = ptr;
  }

  static get version(): string {
    return String(lib.symbols.dgb_version());
  }

  static get libraryPath(): string {
    return libPath;
  }

  /** Zero-subprocess native process tree memory sampler (used on Windows to prevent console popups). */
  static sampleProcessTreeNative(rootPid: number): {
    processCount: number;
    totalRssKb: number;
  } | null {
    const countBuf = new Int32Array(1);
    const totalKb = Number(
      lib.symbols.dgb_get_process_tree_rss_kb(BigInt(rootPid), countBuf)
    );
    if (totalKb < 0) return null;
    return {
      processCount: countBuf[0] ?? 1,
      totalRssKb: totalKb,
    };
  }

  addBlockDomain(domain: string): boolean {
    if (!this.handle) throw new Error("NativeCore already destroyed");
    return Boolean(lib.symbols.dgb_add_block_domain(this.handle, cstr(domain)));
  }

  shouldBlockUrl(url: string): boolean {
    if (!this.handle) throw new Error("NativeCore already destroyed");
    return Boolean(lib.symbols.dgb_should_block_url(this.handle, cstr(url)));
  }

  isSyncableCookieDomain(domain: string): boolean {
    return Boolean(lib.symbols.dgb_is_syncable_cookie_domain(cstr(domain)));
  }

  getProfileDirSize(profilePath: string): bigint {
    return lib.symbols.dgb_get_profile_dir_size(cstr(profilePath));
  }

  clearHttpCache(profilePath: string): bigint {
    return lib.symbols.dgb_clear_http_cache(cstr(profilePath));
  }

  destroy(): void {
    if (this.handle) {
      lib.symbols.dgb_engine_destroy(this.handle);
      this.handle = null;
    }
  }
}
