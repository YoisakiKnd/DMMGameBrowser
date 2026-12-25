#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>

#include "dgb/ad_blocker.hpp"
#include "dgb/c_api.h"
#include "dgb/cookie_policy.hpp"
#include "dgb/storage_manager.hpp"

namespace fs = std::filesystem;

static void test_ad_blocker() {
  dgb::AdBlocker blocker;
  assert(blocker.should_block_url("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"));
  assert(blocker.should_block_url("https://ad.dmm.co.jp/banner/123"));
  assert(blocker.should_block_url("https://stats.g.doubleclick.net/r/collect"));

  // Core game & login URLs must pass through.
  assert(!blocker.should_block_url("https://pc-play.games.dmm.co.jp/play/kancolle/"));
  assert(!blocker.should_block_url("https://osapi.dmm.com/gadgets/ifr?aid=12345"));
  assert(!blocker.should_block_url("https://accounts.dmm.co.jp/service/login/password"));

  blocker.add_blocked_domain("tracker.example.jp");
  assert(blocker.should_block_url("https://sub.tracker.example.jp/pixel.gif"));
}

static void test_cookie_policy() {
  assert(dgb::CookiePolicy::is_syncable_domain(".dmm.co.jp"));
  assert(dgb::CookiePolicy::is_syncable_domain("pc-play.games.dmm.co.jp"));
  assert(dgb::CookiePolicy::is_syncable_domain("accounts.dmm.com"));
  assert(!dgb::CookiePolicy::is_syncable_domain("ad.dmm.co.jp"));
  assert(!dgb::CookiePolicy::is_syncable_domain("doubleclick.net"));

  std::vector<dgb::CookieRecord> local = {
      {.name = "login_session_id", .value = "old", .domain = ".dmm.co.jp", .updated_at_ms = 100},
      {.name = "ga", .value = "ignore", .domain = ".google-analytics.com", .updated_at_ms = 500},
  };
  std::vector<dgb::CookieRecord> remote = {
      {.name = "login_session_id", .value = "new", .domain = ".dmm.co.jp", .updated_at_ms = 200},
      {.name = "age_check_done", .value = "1", .domain = ".dmm.co.jp", .updated_at_ms = 150},
  };

  auto merged = dgb::CookiePolicy::merge_cookies(local, remote);
  assert(merged.size() == 2);
  assert(merged[0].name == "age_check_done");
  assert(merged[1].name == "login_session_id");
  assert(merged[1].value == "new");
}

static void test_storage_manager_and_c_api() {
  const fs::path tmp = fs::temp_directory_path() / "dgb_core_test_profile";
  std::error_code ec;
  fs::remove_all(tmp, ec);

  fs::create_directories(tmp / "Cache");
  fs::create_directories(tmp / "IndexedDB" / "game_assets");

  {
    std::ofstream f1(tmp / "Cache" / "temp_banner.bin", std::ios::binary);
    f1 << std::string(1024, 'A');
  }
  {
    std::ofstream f2(tmp / "IndexedDB" / "game_assets" / "unity.data", std::ios::binary);
    f2 << std::string(2048, 'B');
  }

  assert(dgb_get_profile_dir_size(tmp.string().c_str()) == 3072);
  const int64_t reclaimed = dgb_clear_http_cache(tmp.string().c_str());
  assert(reclaimed == 1024);

  // IndexedDB game assets must remain intact.
  assert(fs::exists(tmp / "IndexedDB" / "game_assets" / "unity.data"));
  assert(dgb_get_profile_dir_size(tmp.string().c_str()) == 2048);

  DgbEngine* eng = dgb_engine_create();
  assert(eng != nullptr);
  assert(dgb_should_block_url(eng, "https://ad.dmm.co.jp/x"));
  assert(!dgb_should_block_url(eng, "https://pc-play.games.dmm.co.jp/play/test/"));
  dgb_engine_destroy(eng);

  fs::remove_all(tmp, ec);
}

int main() {
  test_ad_blocker();
  test_cookie_policy();
  test_storage_manager_and_c_api();
  std::cout << "All dgb_core C++ tests passed! (version " << dgb_version() << ")\n";
  return 0;
}
