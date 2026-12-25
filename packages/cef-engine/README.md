# packages/cef-engine

桌面端 C++ **CEF (Alloy Runtime)** 内核宿主。

## 两个阶段
1. **阶段 1（快速验证）**：从 Spotify CEF Automated Builds 下载对应平台的 **Minimal Distribution**，解压到 `third_party/cef/`，然后设置 `CEF_ROOT` 即可开启 `-DDGB_BUILD_CEF_ENGINE=ON` 编译。
2. **阶段 2（终极自编译裁剪内核）**：使用 `scripts/build-cef/gn_args_minimal.txt` 中的 `GN_DEFINES` 从源码编译去除了 PDF/Extensions/WebRTC/Spellcheck 且启用了 `proprietary_codecs=true`（H.264/AAC）的极简版 CEF，直接替换 `third_party/cef/` 即可无痛切换。
