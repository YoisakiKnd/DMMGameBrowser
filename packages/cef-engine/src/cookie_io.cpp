#include "cookie_io.hpp"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include "include/cef_cookie.h"
#include "include/internal/cef_time.h"
#include "include/wrapper/cef_helpers.h"

namespace dgb::cef {

namespace {

int64_t now_ms() {
  using namespace std::chrono;
  return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

std::string json_escape(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char c : input) {
    switch (c) {
      case '"':  out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b";  break;
      case '\f': out += "\\f";  break;
      case '\n': out += "\\n";  break;
      case '\r': out += "\\r";  break;
      case '\t': out += "\\t";  break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string same_site_to_string(cef_cookie_same_site_t ss) {
  switch (ss) {
    case CEF_COOKIE_SAME_SITE_STRICT_MODE:
      return "Strict";
    case CEF_COOKIE_SAME_SITE_LAX_MODE:
      return "Lax";
    case CEF_COOKIE_SAME_SITE_NO_RESTRICTION:
    case CEF_COOKIE_SAME_SITE_UNSPECIFIED:
    default:
      return "None";
  }
}

cef_cookie_same_site_t string_to_same_site(const std::string& s) {
  if (s == "Strict") return CEF_COOKIE_SAME_SITE_STRICT_MODE;
  if (s == "Lax") return CEF_COOKIE_SAME_SITE_LAX_MODE;
  return CEF_COOKIE_SAME_SITE_NO_RESTRICTION;
}

// Minimal exception-free JSON parser tailored for CookieItem[] arrays.
class MiniJsonParser {
 public:
  explicit MiniJsonParser(const std::string& src) : src_(src), pos_(0) {}

  bool parse_cookie_array(std::vector<dgb::CookieRecord>& out) {
    skip_ws();
    if (!consume('[')) return false;
    skip_ws();
    if (consume(']')) return true;

    while (true) {
      dgb::CookieRecord rec;
      if (!parse_cookie_object(rec)) return false;
      out.push_back(std::move(rec));
      skip_ws();
      if (consume(']')) return true;
      if (!consume(',')) return false;
    }
  }

 private:
  void skip_ws() {
    while (pos_ < src_.size()) {
      char c = src_[pos_];
      if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  bool consume(char expected) {
    skip_ws();
    if (pos_ < src_.size() && src_[pos_] == expected) {
      ++pos_;
      return true;
    }
    return false;
  }

  bool parse_string(std::string& out) {
    skip_ws();
    if (pos_ >= src_.size() || src_[pos_] != '"') return false;
    ++pos_;
    out.clear();
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return true;
      if (c == '\\') {
        if (pos_ >= src_.size()) return false;
        char esc = src_[pos_++];
        switch (esc) {
          case '"':  out.push_back('"');  break;
          case '\\': out.push_back('\\'); break;
          case '/':  out.push_back('/');  break;
          case 'b':  out.push_back('\b'); break;
          case 'f':  out.push_back('\f'); break;
          case 'n':  out.push_back('\n'); break;
          case 'r':  out.push_back('\r'); break;
          case 't':  out.push_back('\t'); break;
          case 'u': {
            if (pos_ + 4 > src_.size()) return false;
            std::string hex = src_.substr(pos_, 4);
            pos_ += 4;
            unsigned long cp = std::strtoul(hex.c_str(), nullptr, 16);
            if (cp < 0x80) {
              out.push_back(static_cast<char>(cp));
            } else if (cp < 0x800) {
              out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
              out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
            } else {
              out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
              out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
              out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
            }
            break;
          }
          default:
            out.push_back(esc);
            break;
        }
      } else {
        out.push_back(c);
      }
    }
    return false;
  }

  bool parse_int64(int64_t& out) {
    skip_ws();
    if (pos_ >= src_.size()) return false;
    const char* start = src_.c_str() + pos_;
    char* end = nullptr;
    long long val = std::strtoll(start, &end, 10);
    if (end == start) return false;
    pos_ = static_cast<size_t>(end - src_.c_str());
    // Skip optional fractional part if any
    if (pos_ < src_.size() && src_[pos_] == '.') {
      ++pos_;
      while (pos_ < src_.size() && src_[pos_] >= '0' && src_[pos_] <= '9') ++pos_;
    }
    out = static_cast<int64_t>(val);
    return true;
  }

  bool parse_bool(bool& out) {
    skip_ws();
    if (src_.compare(pos_, 4, "true") == 0) {
      pos_ += 4;
      out = true;
      return true;
    }
    if (src_.compare(pos_, 5, "false") == 0) {
      pos_ += 5;
      out = false;
      return true;
    }
    return false;
  }

  bool skip_unknown_value() {
    skip_ws();
    if (pos_ >= src_.size()) return false;
    char c = src_[pos_];
    if (c == '"') {
      std::string dummy;
      return parse_string(dummy);
    }
    if (c == '{') {
      ++pos_;
      int depth = 1;
      while (pos_ < src_.size() && depth > 0) {
        if (src_[pos_] == '"') {
          std::string dummy;
          if (!parse_string(dummy)) return false;
        } else {
          if (src_[pos_] == '{') ++depth;
          else if (src_[pos_] == '}') --depth;
          ++pos_;
        }
      }
      return depth == 0;
    }
    if (c == '[') {
      ++pos_;
      int depth = 1;
      while (pos_ < src_.size() && depth > 0) {
        if (src_[pos_] == '"') {
          std::string dummy;
          if (!parse_string(dummy)) return false;
        } else {
          if (src_[pos_] == '[') ++depth;
          else if (src_[pos_] == ']') --depth;
          ++pos_;
        }
      }
      return depth == 0;
    }
    while (pos_ < src_.size()) {
      char ch = src_[pos_];
      if (ch == ',' || ch == '}' || ch == ']' || ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t') {
        break;
      }
      ++pos_;
    }
    return true;
  }

  bool parse_cookie_object(dgb::CookieRecord& rec) {
    if (!consume('{')) return false;
    skip_ws();
    if (consume('}')) return true;

    while (true) {
      std::string key;
      if (!parse_string(key)) return false;
      if (!consume(':')) return false;

      if (key == "name") {
        if (!parse_string(rec.name)) return false;
      } else if (key == "value") {
        if (!parse_string(rec.value)) return false;
      } else if (key == "domain") {
        if (!parse_string(rec.domain)) return false;
      } else if (key == "path") {
        if (!parse_string(rec.path)) return false;
      } else if (key == "sameSite") {
        if (!parse_string(rec.same_site)) return false;
      } else if (key == "expiresUnix") {
        if (!parse_int64(rec.expires_unix)) return false;
      } else if (key == "updatedAt") {
        if (!parse_int64(rec.updated_at_ms)) return false;
      } else if (key == "secure") {
        if (!parse_bool(rec.secure)) return false;
      } else if (key == "httpOnly") {
        if (!parse_bool(rec.http_only)) return false;
      } else {
        if (!skip_unknown_value()) return false;
      }

      skip_ws();
      if (consume('}')) return true;
      if (!consume(',')) return false;
    }
  }

  const std::string& src_;
  size_t pos_;
};

void write_cookies_json(const std::string& path,
                        const std::vector<dgb::CookieRecord>& cookies) {
  std::ofstream out(path, std::ios::binary | std::ios::trunc);
  if (!out) {
    std::fprintf(stderr, "[DGB-CEF] Failed to open cookie export file: %s\n", path.c_str());
    return;
  }

  out << "[\n";
  for (size_t i = 0; i < cookies.size(); ++i) {
    const auto& c = cookies[i];
    out << "  {"
        << "\"name\":\"" << json_escape(c.name) << "\","
        << "\"value\":\"" << json_escape(c.value) << "\","
        << "\"domain\":\"" << json_escape(c.domain) << "\","
        << "\"path\":\"" << json_escape(c.path) << "\","
        << "\"expiresUnix\":" << c.expires_unix << ","
        << "\"secure\":" << (c.secure ? "true" : "false") << ","
        << "\"httpOnly\":" << (c.http_only ? "true" : "false") << ","
        << "\"sameSite\":\"" << json_escape(c.same_site) << "\","
        << "\"updatedAt\":" << c.updated_at_ms
        << "}" << (i + 1 < cookies.size() ? "," : "") << "\n";
  }
  out << "]\n";
  out.flush();
}

class ExportCookiesVisitor : public CefCookieVisitor {
 public:
  ExportCookiesVisitor(std::string output_path, std::function<void(int)> on_complete)
      : output_path_(std::move(output_path)),
        on_complete_(std::move(on_complete)),
        timestamp_ms_(now_ms()) {}

  ~ExportCookiesVisitor() override {
    // Called after VisitAllCookies finishes (even if store has 0 cookies).
    write_cookies_json(output_path_, collected_);
    std::fprintf(stdout,
                 "[DGB-CEF] Exported %zu allowlisted DMM/FANZA cookie(s) to %s\n",
                 collected_.size(), output_path_.c_str());
    std::fflush(stdout);
    if (on_complete_) {
      on_complete_(static_cast<int>(collected_.size()));
    }
  }

  bool Visit(const CefCookie& cookie,
             int /*count*/,
             int /*total*/,
             bool& /*deleteCookie*/) override {
    const std::string domain = CefString(&cookie.domain).ToString();
    if (!dgb::CookiePolicy::is_syncable_domain(domain)) {
      return true;
    }

    dgb::CookieRecord rec;
    rec.name = CefString(&cookie.name).ToString();
    rec.value = CefString(&cookie.value).ToString();
    rec.domain = domain;
    rec.path = CefString(&cookie.path).ToString();
    if (rec.path.empty()) rec.path = "/";
    rec.secure = cookie.secure != 0;
    rec.http_only = cookie.httponly != 0;
    rec.same_site = same_site_to_string(cookie.same_site);
    rec.updated_at_ms = timestamp_ms_;

    if (cookie.has_expires) {
      cef_time_t ct{};
      if (cef_time_from_basetime(cookie.expires, &ct)) {
        time_t unix_ts = 0;
        if (cef_time_to_timet(&ct, &unix_ts)) {
          rec.expires_unix = static_cast<int64_t>(unix_ts);
        }
      }
    } else {
      rec.expires_unix = 0;
    }

    collected_.push_back(std::move(rec));
    return true;
  }

 private:
  std::string output_path_;
  std::function<void(int)> on_complete_;
  int64_t timestamp_ms_;
  std::vector<dgb::CookieRecord> collected_;

  IMPLEMENT_REFCOUNTING(ExportCookiesVisitor);
};

class FlushCallback : public CefCompletionCallback {
 public:
  explicit FlushCallback(std::function<void()> cb) : cb_(std::move(cb)) {}
  void OnComplete() override {
    if (cb_) cb_();
  }

 private:
  std::function<void()> cb_;
  IMPLEMENT_REFCOUNTING(FlushCallback);
};

struct ImportBatchState {
  int remaining = 0;
  int succeeded = 0;
  CefRefPtr<CefCookieManager> manager;
  std::function<void(int)> on_complete;
};

class SetCookieBatchCallback : public CefSetCookieCallback {
 public:
  explicit SetCookieBatchCallback(std::shared_ptr<ImportBatchState> state)
      : state_(std::move(state)) {}

  void OnComplete(bool success) override {
    if (success) state_->succeeded++;
    state_->remaining--;
    if (state_->remaining <= 0) {
      auto state = state_;
      auto finish = [state]() {
        std::fprintf(stdout,
                     "[DGB-CEF] Imported & flushed %d allowlisted cookie(s)\n",
                     state->succeeded);
        std::fflush(stdout);
        if (state->on_complete) {
          state->on_complete(state->succeeded);
        }
      };
      if (!state->manager->FlushStore(new FlushCallback(finish))) {
        finish();
      }
    }
  }

 private:
  std::shared_ptr<ImportBatchState> state_;
  IMPLEMENT_REFCOUNTING(SetCookieBatchCallback);
};

}  // namespace

void export_syncable_cookies_async(const std::string& output_json_path,
                                   std::function<void(int)> on_complete) {
  CEF_REQUIRE_UI_THREAD();
  auto manager = CefCookieManager::GetGlobalManager(nullptr);
  if (!manager) {
    if (on_complete) on_complete(0);
    return;
  }

  CefRefPtr<ExportCookiesVisitor> visitor(
      new ExportCookiesVisitor(output_json_path, std::move(on_complete)));
  if (!manager->VisitAllCookies(visitor)) {
    // Visitor destructor will still run when refcount drops, writing empty array.
  }
}

void import_syncable_cookies_async(const std::string& input_json_path,
                                   std::function<void(int)> on_complete) {
  CEF_REQUIRE_UI_THREAD();
  std::ifstream in(input_json_path, std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "[DGB-CEF] Cookie import file not found: %s\n",
                 input_json_path.c_str());
    if (on_complete) on_complete(0);
    return;
  }

  std::ostringstream ss;
  ss << in.rdbuf();
  const std::string content = ss.str();

  std::vector<dgb::CookieRecord> parsed;
  MiniJsonParser parser(content);
  if (!parser.parse_cookie_array(parsed)) {
    std::fprintf(stderr, "[DGB-CEF] Failed to parse cookie import JSON: %s\n",
                 input_json_path.c_str());
    if (on_complete) on_complete(0);
    return;
  }

  std::vector<dgb::CookieRecord> filtered;
  filtered.reserve(parsed.size());
  for (auto& rec : parsed) {
    if (!rec.name.empty() && dgb::CookiePolicy::is_syncable_domain(rec.domain)) {
      filtered.push_back(std::move(rec));
    }
  }

  auto manager = CefCookieManager::GetGlobalManager(nullptr);
  if (!manager || filtered.empty()) {
    if (on_complete) on_complete(0);
    return;
  }

  auto state = std::make_shared<ImportBatchState>();
  state->remaining = static_cast<int>(filtered.size());
  state->manager = manager;
  state->on_complete = std::move(on_complete);

  for (const auto& rec : filtered) {
    CefCookie cookie{};
    CefString(&cookie.name).FromString(rec.name);
    CefString(&cookie.value).FromString(rec.value);
    CefString(&cookie.path).FromString(rec.path.empty() ? "/" : rec.path);
    cookie.secure = rec.secure ? 1 : 0;
    cookie.httponly = rec.http_only ? 1 : 0;
    cookie.same_site = string_to_same_site(rec.same_site);

    if (rec.expires_unix > 0) {
      cef_time_t ct{};
      if (cef_time_from_timet(static_cast<time_t>(rec.expires_unix), &ct)) {
        cef_basetime_t bt{};
        if (cef_time_to_basetime(&ct, &bt)) {
          cookie.has_expires = 1;
          cookie.expires = bt;
        }
      }
    }

    // Domain cookie starts with '.'; host-only cookie leaves cookie.domain empty.
    std::string url_host = rec.domain;
    if (!url_host.empty() && url_host.front() == '.') {
      CefString(&cookie.domain).FromString(rec.domain);
      url_host = url_host.substr(1);
    }

    const std::string scheme = rec.secure ? "https://" : "http://";
    const std::string cookie_url = scheme + url_host + (rec.path.empty() ? "/" : rec.path);

    CefRefPtr<SetCookieBatchCallback> cb(new SetCookieBatchCallback(state));
    if (!manager->SetCookie(cookie_url, cookie, cb)) {
      cb->OnComplete(false);
    }
  }
}

}  // namespace dgb::cef
