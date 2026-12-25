#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace dgb::cef {

struct LowMemoryLaunchConfig {
  /** Isolated root directory for game profiles (IndexedDB + Cookies + Cache). */
  std::string root_cache_path;
  /** Cap HTTP cache in MB so caches don't bloat disk while IndexedDB stays intact. */
  int max_http_cache_mb = 128;
  /** Keep DMM's nested cross-site iframes in a single renderer per game. */
  bool single_renderer_per_game = true;
  /** Optional V8 old-space heap cap in MB (0 = default). */
  int v8_max_heap_mb = 1024;
  /** Optional proxy URL (e.g. "http://127.0.0.1:7890" or "socks5://127.0.0.1:1080"). */
  std::string proxy_server;
  /** Unified User-Agent across devices to avoid DMM session invalidation. */
  std::string user_agent;
};

/**
 * Builds the Chromium/CEF Alloy command-line switches tuned for minimal memory
 * footprint while preserving full WebGL 2.0 / WASM / H.264 playback for DMM games.
 */
std::vector<std::string> build_low_memory_switches(const LowMemoryLaunchConfig& cfg);

}  // namespace dgb::cef
