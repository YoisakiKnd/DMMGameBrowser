<p align="center">
  <img src="./assets/icon.png" width="112" height="112" alt="DMMGameBrowser Icon" />
</p>

<h1 align="center">DMMGameBrowser</h1>

<p align="center">
  面向 DMM / FANZA 网页游戏的<strong>低内存、便携、多标签、内置 H.264/AAC 解码器</strong>专用桌面浏览器（C++20 + CEF 158 Alloy + Bun，零 Rust）
</p>

---

## 一键安装

### Windows (Scoop)
内置自动持久化 `./data/` 目录（零 C 盘 AppData 写入，更新不丢存档与 Cookie）：

```powershell
scoop bucket add dmmgamebrowser https://github.com/YoisakiKnd/DMMGameBrowser
scoop install dmmgamebrowser/dmmgamebrowser
```

### macOS Apple Silicon (Homebrew Cask)
安装原生 `DMMGameBrowser.app` 到 `/Applications` 并提供 `dmmgamebrowser` 命令行入口：

```bash
brew tap YoisakiKnd/dmmgamebrowser https://github.com/YoisakiKnd/DMMGameBrowser
brew install --cask --no-quarantine dmmgamebrowser
```

### 手动绿色版
前往 [Releases](https://github.com/YoisakiKnd/DMMGameBrowser/releases) 下载对应平台压缩包（Windows x64 / macOS arm64 / Linux x64），解压到任意可写目录即用，所有配置与缓存默认保存在本目录 `data/` 下。

---

## 核心特性

- **Arc 风格单侧栏 + 原生 CEF 多标签统一壳体**：无冗余顶栏，支持 `Cmd/Ctrl+B` 折叠侧栏、深浅主题自动记忆、侧栏底部实时内存指示与一键切换日区代理。
- **内置 H.264 / AAC / HEVC 商业解码器（CEF 158）**：开箱流畅运行《闪耀星骑士》《像素深渊》《舰队 Collection》等 Unity WebGL / HTML5 游戏及 MP4 过场动画。
- **全游戏通用纯净脱壳 + 跨帧 `<canvas>` 真身锁定**：3 层链路自动隐藏 DMM 外壳与 `おしらせ` 公告框，完整保留 `<video>` 过场与 Unity 帧缓冲。
- **内置 DMM/FANZA 域名分流代理 + 一键自动探测**：支持 HTTP / SOCKS5 上游代理，不改系统全局代理，可自动扫描本机 Clash Verge / Mihomo / v2rayN / Sing-box / Surge 端口。
- **端到端加密多端同步（PBKDF2 + AES-256-GCM）**：通过原生 `CefCookieManager` 同步 `HttpOnly` 登录态与游戏配置，支持 WebDAV 与本地云盘文件。
- **便携零 C 盘写入 + 后台挂机满帧**：相对路径存储支持整目录搬迁，关闭标签立刻回收渲染进程内存，切屏挂机不节流降帧。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Cmd/Ctrl + B` | 折叠 / 展开左侧栏 |
| `Cmd/Ctrl + W` | 关闭当前游戏标签并释放内存 |
| `Cmd/Ctrl + [` / `]` | 切换已打开标签 |
| `F11` / `Alt + Enter` | 无边框纯游戏全屏 |
| `Cmd/Ctrl + Shift + D` | 切换纯净脱壳 / 完整网页 |
| `Cmd/Ctrl + Shift + E` | 抓取最内层游戏源直开（`Alt+←` 返回） |
| `Cmd/Ctrl + 1` / `2` | 1:1 原生分辨率贴合 / 等比适配与铺满切换 |
| `Cmd/Ctrl + M` | 静音 / 取消静音 |
| `Cmd/Ctrl + Shift + H` | 老板键（全静音最小化） |
| `Cmd/Ctrl + Shift + S` | 无损 PNG 截图 |
| `F12` | 打开开发者工具 |

---

## 架构概览

- **`packages/core-cpp`**：共享 C++20 核心层，负责底层广告域名过滤、DMM/FANZA Cookie 白名单与隔离目录安全清理（保留 `IndexedDB` 游戏资源），提供稳定 C ABI。
- **`packages/cef-engine`**：C++ **CEF 158 Alloy** 多标签宿主（原生 Views 壳体、商业解码器、跨帧脱壳、无损截图与 Cookie 导出注入）。
- **`packages/shared-ts`**：共享类型与 WebCrypto AES-256-GCM 加密同步库。
- **`apps/desktop`**：Bun 桌面启动器（SQLite 游戏库、内置分流代理、SSE 状态推流、本地代理自动探测）。
- **`apps/mobile`**：React Native 移动端同步与 WebView 骨架。

## 本地开发与构建

```bash
bun install
bun run build:cpp && bun run test:cpp
bun run fetch:cef          # 自动拉取带 H.264/AAC/HEVC 的 CEF 158
bun run build:cef          # 编译原生桌面内核（macOS / Windows / Linux）
bun test                   # 运行全部单元、集成与真实 CEF Cookie 同步测试
bun run desktop:ui         # 启动本地桌面端
bun run package:desktop    # 打出当前平台独立发布压缩包
```
