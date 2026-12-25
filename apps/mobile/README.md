# apps/mobile (React Native)

移动端（iOS / iPadOS + Android）完整工程骨架，与桌面端共享 **`packages/core-cpp`**（C++20 广告过滤/Cookie 白名单/缓存清理）与 **`packages/shared-ts`**（AES-256-GCM 端到端同步协议与 DMM/FANZA 脱壳脚本）。

## 目录结构

- `src/storage/mobileStore.ts`：移动端状态与游戏库持久化层（可直连 `@react-native-async-storage/async-storage` / MMKV）。
- `src/sync/mobileSync.ts`：与桌面端 100% 互通的 AES-256-GCM 端到端 WebDAV / 加密包同步引擎。
- `src/native/MobileWebViewBridge.ts`：跨 iOS/Android 统一的脱壳注入与 Cookie 桥接契约。
- `src/theme/fluent.ts`：与桌面端一致的 WinUI 3 / Fluent 2 深浅色设计 Token。
- `ios/DgbBrowserModule.swift`：iOS 原生 `WKWebView` + `WKHTTPCookieStore`（读写 `HttpOnly` Cookie）+ iOS 17+ `NWProxyConfig` 独立代理模块。
- `android/DgbGeckoBridge.kt` & `android/jni_bridge.cpp` & `android/CMakeLists.txt`：Android 自打包 **Mozilla GeckoView**（独立 `filesDir` 防系统清缓存）+ JNI 直连 `packages/core-cpp` 广告拦截与缓存清理。
- `cpp/dgb_jsi_binding.cpp`：React Native 新架构 C++ JSI 绑定层。

## 本地验证（无需启动模拟器）

```bash
bun test apps/mobile/src/mobile.test.ts
```

> 后续打包真机 iOS / Android 时，在 `apps/mobile` 下安装 `react-native` 并执行 `pod install`（需完整版 Xcode）或 Gradle 同步即可直接挂载上述原生桥接代码。
