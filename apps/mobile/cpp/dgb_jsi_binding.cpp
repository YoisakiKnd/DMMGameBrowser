// React Native C++ JSI / TurboModule binding skeleton.
// Links directly against `dgb_core_static` from `packages/core-cpp` so iOS
// and Android share identical ad-blocking, cookie policy, and cache management.
//
// Wire this file into your RN CMakeLists.txt (Android) and Podspec (iOS)
// once `react-native` native projects are initialized.

#include "dgb/ad_blocker.hpp"
#include "dgb/cookie_policy.hpp"
#include "dgb/storage_manager.hpp"

#include <memory>
#include <string>

namespace dgb::mobile {

class NativeCoreBridge {
 public:
  NativeCoreBridge() : blocker_(std::make_unique<dgb::AdBlocker>()) {}

  bool should_block_url(const std::string& url) const {
    return blocker_->should_block_url(url);
  }

  void add_block_domain(const std::string& domain) {
    blocker_->add_blocked_domain(domain);
  }

  bool is_syncable_cookie_domain(const std::string& domain) const {
    return dgb::CookiePolicy::is_syncable_domain(domain);
  }

  int64_t get_profile_dir_size(const std::string& path) const {
    return dgb::StorageManager::directory_size_bytes(path);
  }

  int64_t clear_http_cache(const std::string& path) const {
    return dgb::StorageManager::clear_transient_caches(path);
  }

 private:
  std::unique_ptr<dgb::AdBlocker> blocker_;
};

}  // namespace dgb::mobile
