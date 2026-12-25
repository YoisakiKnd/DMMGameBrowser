#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace dgb {

struct CookieRecord {
  std::string name;
  std::string value;
  std::string domain;
  std::string path = "/";
  int64_t expires_unix = 0;  // 0 means session cookie
  int64_t updated_at_ms = 0;
  bool secure = true;
  bool http_only = false;
  std::string same_site = "None";
};

class CookiePolicy {
 public:
  /**
   * Returns true if the cookie domain should be included in encrypted
   * cross-device synchronization (DMM/FANZA auth & game session domains).
   */
  static bool is_syncable_domain(std::string_view raw_domain);

  /**
   * Merges local and remote cookie sets by (normalized_domain, path, name),
   * keeping the record with the newer updated_at_ms timestamp.
   */
  static std::vector<CookieRecord> merge_cookies(
      const std::vector<CookieRecord>& local_cookies,
      const std::vector<CookieRecord>& remote_cookies);
};

}  // namespace dgb
