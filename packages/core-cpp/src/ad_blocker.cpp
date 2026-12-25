#include "dgb/ad_blocker.hpp"

#include <algorithm>
#include <cctype>

namespace dgb {

namespace {

std::string normalize_domain(std::string_view input) {
  std::string out;
  out.reserve(input.size());
  for (unsigned char c : input) {
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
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

}  // namespace

AdBlocker::AdBlocker() {
  // Core DMM/FANZA gameplay & auth hosts that must never be blocked.
  const char* kDefaultAllowed[] = {
      "accounts.dmm.com",
      "accounts.dmm.co.jp",
      "games.dmm.com",
      "games.dmm.co.jp",
      "play.games.dmm.com",
      "play.games.dmm.co.jp",
      "pc-play.games.dmm.com",
      "pc-play.games.dmm.co.jp",
      "osapi.dmm.com",
      "osapi.dmm.co.jp",
      "netgame-api.dmm.com",
      "netgame-api.dmm.co.jp",
  };
  for (const char* d : kDefaultAllowed) {
    add_allowed_domain(d);
  }

  // Common ad networks, trackers, and telemetry scripts that bloat DMM pages.
  const char* kDefaultBlocked[] = {
      "doubleclick.net",
      "googlesyndication.com",
      "googleadservices.com",
      "googletagmanager.com",
      "google-analytics.com",
      "adservice.google.com",
      "criteo.com",
      "criteo.net",
      "microad.jp",
      "microad.net",
      "im-apps.net",
      "adingo.jp",
      "i-mobile.co.jp",
      "fluct.jp",
      "rubiconproject.com",
      "pubmatic.com",
      "adnxs.com",
      "outbrain.com",
      "taboola.com",
      "popin.cc",
      "scorecardresearch.com",
      "connect.facebook.net",
      "ads-twitter.com",
      "analytics.twitter.com",
      "ad.dmm.com",
      "ad.dmm.co.jp",
      "navismithapis.dmm.com",
      "log.dmm.com",
      "log.dmm.co.jp",
      // Extra Japanese / web marketing & telemetry bloat that slows DMM game boot
      "karte.io",
      "userheat.com",
      "clarity.ms",
      "hotjar.com",
      "bat.bing.com",
      "tr.line.me",
      "b97.yahoo.co.jp",
      "s.yimg.jp",
      "amplitude.com",
      "sentry.io",
      "datadoghq.com",
      "appsflyer.com",
      "adjust.com",
      "branch.io",
      "doubleverify.com",
  };
  for (const char* d : kDefaultBlocked) {
    add_blocked_domain(d);
  }
}

void AdBlocker::add_blocked_domain(std::string_view domain) {
  auto norm = normalize_domain(domain);
  if (!norm.empty()) {
    blocked_domains_.insert(std::move(norm));
  }
}

void AdBlocker::add_allowed_domain(std::string_view domain) {
  auto norm = normalize_domain(domain);
  if (!norm.empty()) {
    allowed_domains_.insert(std::move(norm));
  }
}

std::string AdBlocker::extract_host(std::string_view url) {
  const auto scheme_pos = url.find("://");
  std::string_view rest =
      (scheme_pos == std::string_view::npos) ? url : url.substr(scheme_pos + 3);

  const auto slash_pos = rest.find_first_of("/?#");
  std::string_view authority =
      (slash_pos == std::string_view::npos) ? rest : rest.substr(0, slash_pos);

  const auto at_pos = authority.rfind('@');
  if (at_pos != std::string_view::npos) {
    authority = authority.substr(at_pos + 1);
  }

  // Strip port if present (ignoring IPv6 bracketed literals for simplicity).
  if (!authority.empty() && authority.front() != '[') {
    const auto colon_pos = authority.find(':');
    if (colon_pos != std::string_view::npos) {
      authority = authority.substr(0, colon_pos);
    }
  }

  return normalize_domain(authority);
}

bool AdBlocker::matches_domain_set(
    std::string_view host,
    const std::unordered_set<std::string>& domains) const {
  if (host.empty()) return false;

  std::string_view cursor = host;
  while (true) {
    if (domains.find(std::string(cursor)) != domains.end()) {
      return true;
    }
    const auto dot = cursor.find('.');
    if (dot == std::string_view::npos) {
      break;
    }
    cursor = cursor.substr(dot + 1);
  }
  return false;
}

bool AdBlocker::should_block_url(std::string_view url) const {
  const std::string host = extract_host(url);
  if (host.empty()) return false;
  if (matches_domain_set(host, allowed_domains_)) {
    return false;
  }
  return matches_domain_set(host, blocked_domains_);
}

}  // namespace dgb
