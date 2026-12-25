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
      ? `直接双击「DMMGameBrowser.app」（首次打开若遇系统安全提示，右键 -> 打开），或在终端运行：\n  ./dgb-launcher`
      : process.platform === "win32"
        ? `直接双击「DMMGameBrowserLauncher.exe」即可启动（无黑框，直接弹出 Arc 单侧栏多标签主窗口）。`
        : `在终端运行：\n  ./dgb-launcher`;

  return `DMMGameBrowser ${version} (${plat}) — 自包含绿色正式版
================================================================

本压缩包已内置完整运行环境（无需安装 Bun、Node.js 或 Chrome）：
- 单文件桌面启动器（Arc 风格单侧栏多标签统一壳体）
- C++20 共享核心（广告拦截、Cookie 白名单、隔离目录安全清理）
- 独立打包的 CEF 158 Alloy 内核（内置 H.264 / AAC / HEVC 商业解码器）

【如何启动】
${launchHint}

【常用快捷键】
- Cmd/Ctrl + B         : 折叠 / 展开左侧栏
- Cmd/Ctrl + W         : 关闭当前游戏标签并立刻释放渲染进程内存
- Cmd/Ctrl + [ / ]     : 切换已打开标签
- F11 / Alt + Enter    : 无边框纯游戏全屏
- Cmd/Ctrl + Shift + E : 抓取最内层游戏源直开（Alt+Left 返回）
- Cmd/Ctrl + 1         : 1:1 贴合游戏原生分辨率
- Cmd/Ctrl + 2         : 切换「等比完整 (Fit)」/「铺满无黑边 (Fill)」
- Cmd/Ctrl + M         : 一键静音 / 取消静音
- Cmd/Ctrl + Shift + T : 窗口置顶开关
- Cmd/Ctrl + Shift + H : 老板键（全静音最小化）
- Cmd/Ctrl + Shift + S : 无损 PNG 截图
- Cmd/Ctrl + Shift + D : 切换纯净脱壳 / 完整 DMM 网页
- F5 / Cmd/Ctrl + R    : 刷新游戏
- F12                  : 打开开发者工具

【便携模式与包管理器安装】
- 解压到任意可写目录（如 D 盘、移动硬盘），所有数据默认保存在本目录 data/ 下，零 C 盘写入。
- Windows Scoop：
    scoop bucket add dmmgamebrowser https://github.com/YoisakiKnd/DMMGameBrowser
    scoop install dmmgamebrowser/dmmgamebrowser
- macOS Homebrew：
    brew tap YoisakiKnd/dmmgamebrowser https://github.com/YoisakiKnd/DMMGameBrowser
    brew install --cask dmmgamebrowser
`;
}

function buildMacLauncherInfoPlist(version: string): string {
  const cleanVer = version.replace(/^v/, "");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>DMMGameBrowser</string>
  <key>CFBundleExecutable</key>
  <string>dgb-launcher</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.dgb.DMMGameBrowser.launcher</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>DMMGameBrowser</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${cleanVer}</string>
  <key>CFBundleVersion</key>
  <string>${cleanVer}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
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
  mkdirSync(stageDir, { recursive: true });

  // Locate C++20 shared core library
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

  if (process.platform === "darwin") {
    // Build a true self-contained macOS DMMGameBrowser.app (ideal for Homebrew Cask & Dock!)
    // Structure:
    //   DMMGameBrowser.app/
    //     Contents/Info.plist
    //     Contents/MacOS/dgb-launcher
    //     Contents/Frameworks/libdgb_core.dylib
    //     Contents/Resources/AppIcon.icns
    //     Contents/Resources/runtime/DMMGameBrowser.app
    const launcherApp = join(stageDir, "DMMGameBrowser.app");
    const appContents = join(launcherApp, "Contents");
    const appMacOS = join(appContents, "MacOS");
    const appFrameworks = join(appContents, "Frameworks");
    const appResources = join(appContents, "Resources");
    const appRuntime = join(appResources, "runtime");
    mkdirSync(appMacOS, { recursive: true });
    mkdirSync(appFrameworks, { recursive: true });
    mkdirSync(appRuntime, { recursive: true });

    const launcherOut = join(appMacOS, "dgb-launcher");
    console.log(`[package] Compiling macOS .app launcher -> DMMGameBrowser.app`);
    runChecked("bun", [
      "build",
      "--compile",
      "--minify",
      join(ROOT, "apps/desktop/src/ui-entry.ts"),
      "--outfile",
      launcherOut,
    ]);

    copyFileSync(coreLibSrc, join(appFrameworks, coreLibName));
    const icnsSrc = join(ROOT, "packages/cef-engine/resources/mac/AppIcon.icns");
    if (existsSync(icnsSrc)) {
      copyFileSync(icnsSrc, join(appResources, "AppIcon.icns"));
    }
    writeFileSync(join(appContents, "Info.plist"), buildMacLauncherInfoPlist(version), "utf8");

    const cefAppSrc = findFirstExisting(
      [
        join(ROOT, "build/packages/cef-engine/DMMGameBrowser.app"),
        join(ROOT, "build/packages/cef-engine/Release/DMMGameBrowser.app"),
      ],
      "DMMGameBrowser.app"
    );
    runChecked("cp", ["-a", cefAppSrc, join(appRuntime, "DMMGameBrowser.app")]);

    // Convenience CLI wrapper next to the .app bundle
    const cliShim = join(stageDir, "dgb-launcher");
    writeFileSync(
      cliShim,
      `#!/bin/zsh\nDIR="$(cd "$(dirname "$0")" && pwd)"\nexec "$DIR/DMMGameBrowser.app/Contents/MacOS/dgb-launcher" "$@"\n`,
      "utf8"
    );
    chmodSync(cliShim, 0o755);
    console.log(`[package] Packaged macOS DMMGameBrowser.app (with AppIcon.icns & CEF 158 runtime)`);
  } else {
    mkdirSync(runtimeDir, { recursive: true });

    // 1. Compile standalone launcher binary with embedded HTML & custom Windows .ico
    const launcherExeName =
      process.platform === "win32" ? "DMMGameBrowserLauncher.exe" : "dgb-launcher";
    const launcherOut = join(stageDir, launcherExeName);
    console.log(`[package] Compiling standalone launcher -> ${launcherExeName}`);
    const compileArgs = ["build", "--compile", "--minify"];
    if (process.platform === "win32") {
      compileArgs.push("--windows-hide-console");
      const winIco = join(ROOT, "packages/cef-engine/resources/win/app.ico");
      if (existsSync(winIco)) {
        compileArgs.push(`--windows-icon=${winIco}`);
      }
      compileArgs.push("--windows-title=DMMGameBrowser");
      compileArgs.push("--windows-description=Low-memory DMM/FANZA Game Browser");
    }
    compileArgs.push(join(ROOT, "apps/desktop/src/ui-entry.ts"), "--outfile", launcherOut);
    runChecked("bun", compileArgs);

    // 2. Copy C++20 shared core library next to the launcher
    copyFileSync(coreLibSrc, join(stageDir, coreLibName));
    console.log(`[package] Copied C++20 core -> ${coreLibName}`);

    // 3. Copy compiled CEF Alloy browser kernel into runtime/
    const cefOutDir = findFirstExisting(
      [
        join(ROOT, "build/packages/cef-engine/Release"),
        join(ROOT, "build/packages/cef-engine"),
      ],
      "CEF Alloy Release directory"
    );
    if (process.platform === "linux") {
      runChecked("cp", ["-a", `${cefOutDir}/.`, runtimeDir]);
      const iconPng = join(ROOT, "assets/icon.png");
      if (existsSync(iconPng)) {
        copyFileSync(iconPng, join(stageDir, "icon.png"));
      }
      writeFileSync(
        join(stageDir, "DMMGameBrowser.desktop"),
        `[Desktop Entry]\nType=Application\nName=DMMGameBrowser\nComment=Low-memory DMM & FANZA Game Browser\nExec=./dgb-launcher\nIcon=./icon.png\nCategories=Game;\nTerminal=false\n`,
        "utf8"
      );
    } else {
      cpSync(cefOutDir, runtimeDir, { recursive: true, force: true });
    }
    console.log(`[package] Embedded CEF Alloy runtime -> runtime/`);
  }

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
