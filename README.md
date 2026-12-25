# DMMGameBrowser

面向 DMM / FANZA 网页游戏的**低内存、全端同步、自打包裁剪内核**专用浏览器（零 Rust）。

## 架构概览

- **`packages/core-cpp`**：5 端共享 C++20 核心层（零重型网络/TLS 依赖），负责广告域名高速过滤、DMM/FANZA Cookie 白名单筛选与合并、独立资源目录统计与安全清理（保留 `IndexedDB` 游戏资源），提供稳定 C ABI（供桌面 `bun:ffi` 与移动端 React Native JSI 直连）。
- **`packages/cef-engine`**：桌面端 C++ **CEF (Alloy Runtime)** 宿主，支持低内存单进程合并（禁用站点隔离）、底层 C++ 广告拦截、网页脱壳居中美化、独立 `root_cache_path` 隔离，以及通过原生 `CefCookieManager` 实现 `HttpOnly` Cookie 导出与注入（支持静默无窗批处理模式）。
- **`packages/shared-ts`**：桌面（Bun）与移动端（React Native）共享的 TypeScript 包，包含数据结构、脱壳 CSS/JS 脚本、以及基于标准 WebCrypto 的 **PBKDF2 + AES-256-GCM** 端到端加密同步客户端。
- **`apps/desktop`**：Bun 桌面端主控（空载常驻约 ~12 MB），包含 SQLite 游戏库、WinUI 3 / Fluent 2 风格暗色/浅色 Mica 控制台、内置 DMM/FANZA 域名分流代理（支持 HTTP / SOCKS5 上游 + 代理层 C++ 广告拦截）、以及多端加密同步（WebDAV / 本地云盘同步文件）。
- **`apps/mobile`**：React Native 移动端骨架（iOS `WKWebView` / Android `GeckoView` + C++ JSI 链接 `dgb_core_static`）。
- **`scripts/build-cef` & `.github/workflows`**：一键自编译裁剪版 Chromium/CEF 脚本（砍掉 PDF/Extensions/Spellcheck/WebRTC，开启 `proprietary_codecs=true` 支持 H.264/AAC）与三端 GitHub Actions 发布流水线。

## 快速开始

```bash
# 1. 安装工作区依赖
bun install

# 2. 编译 C++20 共享核心并运行全部测试
bun run build:cpp
bun run test:cpp

# 3. 拉取最小 CEF 预编译包（或替换为自编译 Release 产物）并编译桌面 CEF Alloy 应用包
bun run fetch:cef
# 如使用 GitHub Actions 产出的自定义裁剪包：
# bun run fetch:cef -- --custom-url="https://github.com/YoisakiKnd/DMMGameBrowser/releases/download/..."
bun run build:cef

# 4. 运行端到端测试（含 C++ FFI、分流代理与真实 CEF Cookie 导出/注入同步）
bun test

# 5. 启动 WinUI 3 游戏库与分流代理控制台
bun run desktop:ui
```

## 自编译裁剪 CEF 内核

详见 [scripts/build-cef/README.md](./scripts/build-cef/README.md)，或在仓库 **Actions → Build Custom Minimal CEF** 中手动触发云端编译并自动发布到 Releases。
