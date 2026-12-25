import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function runChecked(cmd: string, args: string[], cwd = ROOT) {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function platformTag(): string {
  if (process.platform === "darwin") return `macos-${process.arch}`;
  if (process.platform === "win32") return `windows-${process.arch}`;
  return `linux-${process.arch}`;
}

function findFirstExisting(paths: string[], label: string): string {
  for (const p of paths) {
    if (existsSync(p)) return p;
  }
  throw new Error(`Could not locate ${label}. Checked:\n${paths.join("\n")}`);
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function buildQuickStartReadme(version: string, plat: string): string {
  const launchHint =
    process.platform === "darwin"
      ? `双击「启动 DMMGameBrowser.command」（首次打开若遇系统安全提示，右键 -> 打开），或在终端运行：\n  ./dgb-launcher`
      : process.platform === "win32"
        ? `直接双击「DMMGameBrowserLauncher.exe」即可启动（会自动弹出 WinUI 3 游戏库控制台）。`
        : `在终端运行：\n  ./dgb-launcher`;

  return `DMMGameBrowser ${version} (${plat}) — 预发布自包含绿色版
================================================================

本压缩包已内置完整运行环境（无需安装 Bun、Node.js 或 Chrome）：
- 单文件 WinUI 3 游戏库与分流代理启动器（空载内存约 ~12 MB）
- C++20 共享核心（广告拦截、Cookie 白名单、隔离目录安全清理）
- 独立打包的 CEF Alloy 浏览器内核（位于 runtime/ 目录）

【如何启动】
${launchHint}

【游戏窗口快捷键】
- 自由拖动窗口边框 / 最大化 : 自动按游戏原画比例完整缩放，不再裁切画面
- F11 / Alt + Enter    : 切换无边框全屏（纯游戏画面铺满整块屏幕）
- Cmd/Ctrl + Shift + E : 一键抓取游戏源直开（直接切到最内层游戏源画面，Alt+Left 返回）
- Cmd/Ctrl + 1         : 一键贴合游戏原生 1:1 窗口尺寸（如舰队 Collection 1200×720）
- Cmd/Ctrl + 2         : 切换「等比完整 (Fit)」/「铺满无黑边 (Fill)」模式
- Cmd/Ctrl + M         : 一键静音 / 取消静音
- Cmd/Ctrl + Shift + T : 窗口置顶开关
- Cmd/Ctrl + Shift + H : 老板键（立即隐藏窗口并静音）
- Cmd/Ctrl + Shift + S : 无损 PNG 游戏画面截图
- Cmd/Ctrl + Shift + D : 切换纯净脱壳模式 / 完整 DMM 网页（氪金或看公告时用）
- F5 / Cmd/Ctrl + R    : 刷新游戏

【独立桌面窗口】
- 启动后直接以独立的原生 CEF Alloy 窗口打开 WinUI 3 游戏库（不借用日常浏览器，Windows 版无 CMD 黑框），
  关闭主窗口时整个软件干净退出，不留后台残留。

【默认便携模式（零 C 盘写入，整个文件夹可随意移动）】
- 只要解压到普通可写目录（如 D 盘、E 盘、移动硬盘），所有配置、游戏 IndexedDB 素材、截图与同步包
  默认全部保存在本目录的 data/ 文件夹下，1 个字节都不写 C 盘！
- 默认采用相对路径（./profiles、./screenshots），整个文件夹随便挪到别的盘或别的电脑都能直接接着玩。
- 也支持在左侧「设置 → 资源存储与便携隔离」里填入新路径并点击「迁移现有数据」一键搬家。

【分流代理与多端加密同步】
- 在左侧「设置」可开启内置 DMM/FANZA 域名分流代理（支持 http:// 与 socks5:// 上游日区代理）。
- 在左侧「同步与 Cookie」可使用 PBKDF2 + AES-256-GCM 端到端加密同步配置与 HttpOnly 登录态，
  支持 WebDAV（坚果云/Alist/Nextcloud）或本地云盘文件（iCloud Drive/OneDrive/Syncthing），
  也支持直接粘贴 Chrome 扩展（Cookie-Editor）导出的 JSON 一键导入。
`;
}

function main() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  const version = getArg("--version") ?? `v${pkg.version}`;
  const outDir = resolve(getArg("--out-dir") ?? join(ROOT, "dist"));
  const plat = platformTag();
  const bundleName = `DMMGameBrowser-${version}-${plat}`;
  const stageDir = join(outDir, bundleName);
  const runtimeDir = join(stageDir, "runtime");

  console.log(`[package] Building standalone bundle: ${bundleName}`);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(runtimeDir, { recursive: true });

  // 1. Compile standalone launcher binary with embedded WinUI 3 HTML (zero Bun runtime needed by user)
  const launcherExeName =
    process.platform === "win32" ? "DMMGameBrowserLauncher.exe" : "dgb-launcher";
  const launcherOut = join(stageDir, launcherExeName);
  console.log(`[package] Compiling standalone launcher -> ${launcherExeName}`);
  const compileArgs = [
    "build",
    "--compile",
    "--minify",
  ];
  if (process.platform === "win32") {
    // Hide the black CMD console window on Windows so double-clicking opens only the native WinUI 3 window.
    compileArgs.push("--windows-hide-console");
  }
  compileArgs.push(join(ROOT, "apps/desktop/src/ui-entry.ts"), "--outfile", launcherOut);
  runChecked("bun", compileArgs);

  // 2. Copy C++20 shared core library next to the launcher
  const coreLibSrc =
    process.platform === "darwin"
      ? findFirstExisting(
          [join(ROOT, "build/packages/core-cpp/libdgb_core.dylib")],
          "libdgb_core.dylib"
        )
      : process.platform === "win32"
        ? findFirstExisting(
            [
              join(ROOT, "build/packages/core-cpp/dgb_core.dll"),
              join(ROOT, "build/packages/core-cpp/Release/dgb_core.dll"),
              join(ROOT, "build/packages/core-cpp/libdgb_core.dll"),
            ],
            "dgb_core.dll"
          )
        : findFirstExisting(
            [join(ROOT, "build/packages/core-cpp/libdgb_core.so")],
            "libdgb_core.so"
          );

  const coreLibName =
    process.platform === "darwin"
      ? "libdgb_core.dylib"
      : process.platform === "win32"
        ? "dgb_core.dll"
        : "libdgb_core.so";
  copyFileSync(coreLibSrc, join(stageDir, coreLibName));
  console.log(`[package] Copied C++20 core -> ${coreLibName}`);

  // 3. Copy compiled CEF Alloy browser kernel into runtime/
  if (process.platform === "darwin") {
    const appSrc = findFirstExisting(
      [
        join(ROOT, "build/packages/cef-engine/DMMGameBrowser.app"),
        join(ROOT, "build/packages/cef-engine/Release/DMMGameBrowser.app"),
      ],
      "DMMGameBrowser.app"
    );
    const appDst = join(runtimeDir, "DMMGameBrowser.app");
    // Preserve all macOS framework symlinks with `cp -a`
    runChecked("cp", ["-a", appSrc, appDst]);

    // Add double-click launcher helper for normal macOS users
    const cmdFile = join(stageDir, "启动 DMMGameBrowser.command");
    writeFileSync(
      cmdFile,
      `#!/bin/zsh\ncd "$(dirname "$0")"\nexec ./dgb-launcher\n`,
      "utf8"
    );
    chmodSync(cmdFile, 0o755);
  } else {
    const cefOutDir = findFirstExisting(
      [
        join(ROOT, "build/packages/cef-engine/Release"),
        join(ROOT, "build/packages/cef-engine"),
      ],
      "CEF Alloy Release directory"
    );
    if (process.platform === "linux") {
      runChecked("cp", ["-a", `${cefOutDir}/.`, runtimeDir]);
    } else {
      cpSync(cefOutDir, runtimeDir, { recursive: true, force: true });
    }
  }
  console.log(`[package] Embedded CEF Alloy runtime -> runtime/`);

  // 4. Write user quick-start guide
  writeFileSync(
    join(stageDir, "README-快速使用.txt"),
    buildQuickStartReadme(version, plat),
    "utf8"
  );

  // 5. Create distributable archive + SHA-256 checksum
  let archivePath: string;
  if (process.platform === "win32") {
    archivePath = join(outDir, `${bundleName}.zip`);
    rmSync(archivePath, { force: true });
    runChecked("powershell", [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${stageDir}' -DestinationPath '${archivePath}' -CompressionLevel Optimal`,
    ]);
  } else {
    archivePath = join(outDir, `${bundleName}.tar.gz`);
    rmSync(archivePath, { force: true });
    runChecked("tar", ["-czf", archivePath, "-C", outDir, bundleName]);
  }

  const sizeMb = (statSync(archivePath).size / (1024 * 1024)).toFixed(1);
  const digest = sha256File(archivePath);
  const archiveName = archivePath.split(/[\\/]/).pop()!;
  writeFileSync(
    join(outDir, `${archiveName}.sha256`),
    `${digest}  ${archiveName}\n`,
    "utf8"
  );

  console.log(`\n[package] Standalone release archive ready!`);
  console.log(`  Folder : ${stageDir}`);
  console.log(`  Archive: ${archivePath} (${sizeMb} MB)`);
  console.log(`  SHA256 : ${digest}`);
}

main();
