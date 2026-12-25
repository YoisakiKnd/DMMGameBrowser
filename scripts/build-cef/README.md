# 自编译极简裁剪版 CEF 指南

本目录提供一套完整的 **一键裁剪编译脚本 + GitHub Actions 自动发布流水线**，用于产出专供 DMM / FANZA 游戏使用的极简 **CEF (Alloy Runtime)** 内核。

## 裁剪内容（见 [gn_args_minimal.txt](./gn_args_minimal.txt)）

- **保留核心**：WebGL 2.0 (ANGLE)、WebAssembly、IndexedDB、音频/视频，以及 **`proprietary_codecs=true` + `ffmpeg_branding="Chrome"`**（确保 DMM / FANZA 游戏里的 MP4/H.264 过场动画与 AAC 语音正常播放）。
- **彻底剥离**：PDFium (`enable_pdf=false`)、Chrome 扩展引擎 (`enable_extensions=false`)、拼写检查词典 (`enable_spellcheck=false`)、打印预览、WebRTC、Widevine、SafeBrowsing、Background Mode 与调试符号，并设置 `use_thin_lto=false` 避免 32GB 机器链接 OOM。

---

## 方式一：通过 GitHub Actions 云端自动编三端（推荐）

由于 Chromium + CEF 完整源码检出与编译需要 **`>= 120 GB` 空闲磁盘** 和 **`>= 32 GB` 内存**，标准免费 2-core Runner 磁盘不够，推荐配合 **GitHub Larger Runners** 或 **自托管 Self-Hosted Runner** 使用：

1. 将仓库推送到 GitHub 后，进入 **Actions → Build Custom Minimal CEF → Run workflow**。
2. 选择：
   - `cef_branch`：填 `auto`（自动匹配当前最新稳定版 CEF 分支）或手动填分支号（如 `8078`）。
   - `target`：`macos-arm64` / `windows-x64` / `linux-x64` / `all`。
   - `*_runner`：填你的 Larger Runner 或 `self-hosted` 标签。
   - `publish_release`：勾选后编完自动发布到 GitHub Releases（附带 SHA-256 校验）。
3. 发布完成后，在本机一行命令无痛替换掉官方预编译 CEF：
   ```bash
   bun run fetch:cef -- --custom-url="https://github.com/<你的仓库>/releases/download/cef-minimal-<branch>/<压缩包名>"
   bun run build:cef
   ```

---

## 方式二：本机一键裁剪编译

先跑一次预检（不下载、不编译，检查本机磁盘/内存/Xcode 与展开后的 `GN_DEFINES`）：

```bash
bun run cef:dry-run
```

确认环境就绪后，一键自动拉取 `depot_tools` + `automate-git.py` + 编译裁剪版 CEF 并自动安装覆盖 `third_party/cef/`：

```bash
bun run cef:build-custom
# 编完后重新链接应用包即可生效：
bun run build:cef
```

常用可选参数：
- `--branch=8078`：锁定特定 CEF 分支（默认 `auto` 自动查最新稳定版）
- `--work-dir=/Volumes/ExternalSSD/cef-build`：把 120GB+ 的源码编译目录放到外置高速 SSD！
- `--arch=arm64` 或 `--arch=x64`
- `--ignore-warnings`：跳过磁盘/内存预警强制执行
