#include "dgb/c_api.h"

#include "dgb/ad_blocker.hpp"
#include "dgb/cookie_policy.hpp"
#include "dgb/process_monitor.hpp"
#include "dgb/storage_manager.hpp"

struct DgbEngine {
  dgb::AdBlocker ad_blocker;
};

extern "C" {

const char* dgb_version(void) {
  return "0.1.0";
}

DgbEngine* dgb_engine_create(void) {
  return new DgbEngine();
}

void dgb_engine_destroy(DgbEngine* engine) {
  delete engine;
}

bool dgb_add_block_domain(DgbEngine* engine, const char* domain) {
  if (!engine || !domain) return false;
  engine->ad_blocker.add_blocked_domain(domain);
  return true;
}

bool dgb_should_block_url(const DgbEngine* engine, const char* url) {
  if (!engine || !url) return false;
  return engine->ad_blocker.should_block_url(url);
}

bool dgb_is_syncable_cookie_domain(const char* domain) {
  if (!domain) return false;
  return dgb::CookiePolicy::is_syncable_domain(domain);
}

int64_t dgb_get_profile_dir_size(const char* profile_path) {
  if (!profile_path) return -1;
  return dgb::StorageManager::directory_size_bytes(profile_path);
}

int64_t dgb_clear_http_cache(const char* profile_path) {
  if (!profile_path) return -1;
  return dgb::StorageManager::clear_transient_caches(profile_path);
}

int64_t dgb_get_process_tree_rss_kb(int64_t root_pid, int32_t* out_process_count) {
  const auto res = dgb::sample_process_tree_native(root_pid);
  if (out_process_count) {
    *out_process_count = res.process_count;
  }
  return res.total_rss_kb;
}

}  // extern "C"
