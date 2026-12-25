# apps/mobile (React Native)

移动端（iOS / iPadOS + Android）外壳骨架：

- **共享逻辑**：直接引用 `@dgb/shared-ts`（脱壳 CSS/JS、AES-256-GCM 端到端加密与 WebDAV/R2 同步）并通过 C++ JSI 链接 `packages/core-cpp`（`dgb_core_static`）。
- **iOS / iPadOS**：使用原生 `WKWebView`（受系统无第三方 JIT 限制；iOS 17+ 原生支持独立代理、`WKHTTPCookieStore` 同步 Cookie 与 `WKUserScript` 脱壳注入）。
- **Android**：预留集成 **自打包 GeckoView**（独立 profile 目录、自定义代理、原生广告拦截与 Cookie 读写）。

> 注：本机当前 `xcodebuild` 指向 CommandLineTools，后续初始化 iOS 原生工程（`ios/`）编译真机/模拟器时，安装完整版 Xcode 并执行 `xcode-select -s /Applications/Xcode.app` 即可。
