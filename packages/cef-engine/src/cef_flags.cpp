#include "dgb/cef_engine.hpp"

#include <string>

namespace dgb::cef {

std::vector<std::string> build_low_memory_switches(const LowMemoryLaunchConfig& cfg) {
  std::vector<std::string> switches;

  // 1. Disable unneeded browser-grade caching & speculative preloading.
  switches.emplace_back(
      "--disable-features=BackForwardCache,Prerender2,OptimizationHints,MediaRouter");
  switches.emplace_back("--disable-background-networking");
  switches.emplace_back("--disable-component-update");
  switches.emplace_back("--disable-domain-reliability");
  switches.emplace_back("--disable-sync");
  switches.emplace_back("--disable-spell-checking");
  switches.emplace_back("--disable-extensions");
  switches.emplace_back("--metrics-recording-only");

  // 2. Keep DMM nested iframes (games.dmm.co.jp -> osapi.dmm.com -> game host)
  //    inside a single renderer process instead of spawning 3-4 processes.
  if (cfg.single_renderer_per_game) {
    switches.emplace_back("--disable-site-isolation-trials");
    switches.emplace_back("--renderer-process-limit=1");
  }

  // 3. Constrain HTTP cache without touching IndexedDB game assets.
  if (cfg.max_http_cache_mb > 0) {
    const int64_t bytes = static_cast<int64_t>(cfg.max_http_cache_mb) * 1024 * 1024;
    switches.emplace_back("--disk-cache-size=" + std::to_string(bytes));
  }

  // 4. Ask V8 to favor smaller memory footprint over peak speculative JIT size.
  std::string js_flags = "--optimize-for-size";
  if (cfg.v8_max_heap_mb > 0) {
    js_flags += " --max-old-space-size=" + std::to_string(cfg.v8_max_heap_mb);
  }
  switches.emplace_back("--js-flags=" + js_flags);

  // 5. Optional per-browser proxy & unified User-Agent.
  if (!cfg.proxy_server.empty()) {
    switches.emplace_back("--proxy-server=" + cfg.proxy_server);
  }
  if (!cfg.user_agent.empty()) {
    switches.emplace_back("--user-agent=" + cfg.user_agent);
  }

  return switches;
}

}  // namespace dgb::cef
