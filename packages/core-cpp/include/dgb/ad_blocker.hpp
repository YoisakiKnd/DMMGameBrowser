#pragma once

#include <string>
#include <string_view>
#include <unordered_set>

namespace dgb {

/**
 * Low-overhead host suffix blocker designed for hot-path invocation inside
 * CEF OnBeforeResourceLoad / Android GeckoView / iOS content rules.
 */
class AdBlocker {
 public:
  AdBlocker();

  void add_blocked_domain(std::string_view domain);
  void add_allowed_domain(std::string_view domain);

  bool should_block_url(std::string_view url) const;
  static std::string extract_host(std::string_view url);

 private:
  bool matches_domain_set(
      std::string_view host,
      const std::unordered_set<std::string>& domains) const;

  std::unordered_set<std::string> blocked_domains_;
  std::unordered_set<std::string> allowed_domains_;
};

}  // namespace dgb
