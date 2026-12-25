#include "dgb/cookie_policy.hpp"

#include <algorithm>
#include <cctype>
#include <unordered_map>

namespace dgb {

namespace {

std::string normalize_cookie_domain(std::string_view input) {
  std::string out;
  out.reserve(input.size());
  for (unsigned char c : input) {
    if (c == ' ' || c == '\t') continue;
    out.push_back(static_cast<char>(std::tolower(c)));
  }
  while (!out.empty() && out.front() == '.') {
    out.erase(out.begin());
  }
  while (!out.empty() && out.back() == '.') {
    out.pop_back();
  }
  return out;
}

bool ends_with_domain(std::string_view host, std::string_view suffix) {
  if (host == suffix) return true;
  if (host.size() <= suffix.size()) return false;
  const size_t offset = host.size() - suffix.size();
  return host[offset - 1] == '.' && host.substr(offset) == suffix;
}

}  // namespace

bool CookiePolicy::is_syncable_domain(std::string_view raw_domain) {
  const std::string host = normalize_cookie_domain(raw_domain);
  if (host.empty()) return false;

  // Exclude explicit ad/logging subdomains even under dmm.*
  if (ends_with_domain(host, "ad.dmm.com") ||
      ends_with_domain(host, "ad.dmm.co.jp") ||
      ends_with_domain(host, "log.dmm.com") ||
      ends_with_domain(host, "log.dmm.co.jp")) {
    return false;
  }

  return ends_with_domain(host, "dmm.com") ||
         ends_with_domain(host, "dmm.co.jp");
}

std::vector<CookieRecord> CookiePolicy::merge_cookies(
    const std::vector<CookieRecord>& local_cookies,
    const std::vector<CookieRecord>& remote_cookies) {
  std::unordered_map<std::string, CookieRecord> merged;
  auto make_key = [](const CookieRecord& c) {
    return normalize_cookie_domain(c.domain) + "\n" + c.path + "\n" + c.name;
  };

  auto ingest = [&](const std::vector<CookieRecord>& list) {
    for (const auto& c : list) {
      if (!is_syncable_domain(c.domain)) continue;
      const std::string key = make_key(c);
      auto it = merged.find(key);
      if (it == merged.end() || c.updated_at_ms > it->second.updated_at_ms) {
        merged[key] = c;
      }
    }
  };

  ingest(local_cookies);
  ingest(remote_cookies);

  std::vector<CookieRecord> result;
  result.reserve(merged.size());
  for (auto& [_, rec] : merged) {
    result.push_back(std::move(rec));
  }

  std::sort(result.begin(), result.end(), [](const CookieRecord& a, const CookieRecord& b) {
    if (a.domain != b.domain) return a.domain < b.domain;
    if (a.path != b.path) return a.path < b.path;
    return a.name < b.name;
  });

  return result;
}

}  // namespace dgb
