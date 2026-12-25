import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { CookieItem } from "@dgb/shared-ts";

/**
 * Normalizes both native DGB CookieItem[] and popular browser extension exports
 * (e.g. Cookie-Editor / EditThisCookie using `expirationDate` / `no_restriction`).
 */
export function normalizeIncomingCookies(rawList: unknown): CookieItem[] {
  if (!Array.isArray(rawList)) {
    throw new Error("Cookie JSON must be an array");
  }
  const now = Date.now();
  const out: CookieItem[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name : "";
    const value = typeof obj.value === "string" ? obj.value : "";
    const domain = typeof obj.domain === "string" ? obj.domain.trim() : "";
    if (!name || !domain) continue;

    const path = typeof obj.path === "string" && obj.path.length > 0 ? obj.path : "/";

    let expiresUnix = 0;
    if (typeof obj.expiresUnix === "number" && Number.isFinite(obj.expiresUnix)) {
      expiresUnix = Math.floor(obj.expiresUnix);
    } else if (typeof obj.expirationDate === "number" && Number.isFinite(obj.expirationDate)) {
      expiresUnix = Math.floor(obj.expirationDate);
    }

    const rawSameSite = String(obj.sameSite ?? "None").toLowerCase();
    let sameSite: "Strict" | "Lax" | "None" = "None";
    if (rawSameSite === "strict") sameSite = "Strict";
    else if (rawSameSite === "lax") sameSite = "Lax";

    const secure =
      typeof obj.secure === "boolean" ? obj.secure : sameSite === "None";
    const httpOnly = typeof obj.httpOnly === "boolean" ? obj.httpOnly : false;
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : now;

    out.push({
      name,
      value,
      domain,
      path,
      expiresUnix,
      secure,
      httpOnly,
      sameSite,
      updatedAt,
    });
  }

  return out;
}

export interface CookiePreviewItem {
  name: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None";
  expiresUnix: number;
  valuePreview: string;
}

export function maskCookiesForPreview(cookies: CookieItem[]): CookiePreviewItem[] {
  return cookies.map((c) => {
    const v = c.value;
    const valuePreview =
      v.length <= 8
        ? "•".repeat(Math.max(4, v.length))
        : `${v.slice(0, 3)}••••${v.slice(-3)} (${v.length} chars)`;
    return {
      name: c.name,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expiresUnix: c.expiresUnix,
      valuePreview,
    };
  });
}

function runCefCookieBatch(
  cefBinaryPath: string,
  profileDir: string,
  extraArgs: string[],
  timeoutMs = 15_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    mkdirSync(profileDir, { recursive: true });
    const args = [
      `--dgb-profile-dir=${profileDir}`,
      "--dgb-cookie-only=1",
      "--dgb-low-memory=1",
      ...extraArgs,
    ];

    const child = spawn(cefBinaryPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectRun(new Error(`CEF cookie batch timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.once("error", (err) => {
      clearTimeout(timer);
      rejectRun(err);
    });

    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolveRun({ stdout, stderr });
      } else {
        rejectRun(
          new Error(
            `CEF cookie batch exited with code ${code}. stderr: ${stderr.slice(0, 400)}`
          )
        );
      }
    });
  });
}

export async function exportCookiesFromProfile(
  cefBinaryPath: string,
  profileDir: string
): Promise<CookieItem[]> {
  const tmpFile = join(
    tmpdir(),
    `dgb-cookies-exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
  );
  try {
    await runCefCookieBatch(cefBinaryPath, profileDir, [
      `--dgb-cookies-export=${tmpFile}`,
    ]);
    if (!existsSync(tmpFile)) return [];
    const raw = JSON.parse(readFileSync(tmpFile, "utf8")) as unknown;
    return normalizeIncomingCookies(raw);
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

export async function importCookiesIntoProfile(
  cefBinaryPath: string,
  profileDir: string,
  cookies: CookieItem[]
): Promise<{ importedCount: number }> {
  if (cookies.length === 0) return { importedCount: 0 };

  const tmpFile = join(
    tmpdir(),
    `dgb-cookies-imp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
  );
  try {
    writeFileSync(tmpFile, JSON.stringify(cookies), "utf8");
    const { stdout } = await runCefCookieBatch(cefBinaryPath, profileDir, [
      `--dgb-cookies-import=${tmpFile}`,
    ]);
    const match = stdout.match(/Imported & flushed (\d+) allowlisted cookie/);
    const importedCount = match ? Number(match[1]) : cookies.length;
    return { importedCount };
  } finally {
    rmSync(tmpFile, { force: true });
  }
}
