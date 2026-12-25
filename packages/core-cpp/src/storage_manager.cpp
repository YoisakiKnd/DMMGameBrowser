#include "dgb/storage_manager.hpp"

#include <system_error>
#include <vector>

namespace dgb {

namespace fs = std::filesystem;

int64_t StorageManager::directory_size_bytes(const fs::path& dir) {
  std::error_code ec;
  if (!fs::exists(dir, ec) || !fs::is_directory(dir, ec)) {
    return -1;
  }

  int64_t total = 0;
  fs::recursive_directory_iterator it(
      dir, fs::directory_options::skip_permission_denied, ec);
  fs::recursive_directory_iterator end;

  for (; it != end && !ec; it.increment(ec)) {
    std::error_code file_ec;
    if (it->is_regular_file(file_ec)) {
      const auto sz = it->file_size(file_ec);
      if (!file_ec) {
        total += static_cast<int64_t>(sz);
      }
    }
  }
  return total;
}

int64_t StorageManager::clear_transient_caches(const fs::path& profile_dir) {
  std::error_code ec;
  if (!fs::exists(profile_dir, ec) || !fs::is_directory(profile_dir, ec)) {
    return -1;
  }

  // Only target transient Chromium/CEF cache folders.
  // IndexedDB, Local Storage, Service Worker, and Cookies remain untouched.
  const std::vector<fs::path> cache_rel_paths = {
      "Cache",
      "Code Cache",
      "GPUCache",
      "DawnCache",
      "GrShaderCache",
      "ShaderCache",
      fs::path("Default") / "Cache",
      fs::path("Default") / "Code Cache",
      fs::path("Default") / "GPUCache",
      fs::path("Default") / "DawnCache",
  };

  int64_t reclaimed = 0;
  for (const auto& rel : cache_rel_paths) {
    const fs::path target = profile_dir / rel;
    std::error_code exists_ec;
    if (!fs::exists(target, exists_ec)) continue;

    const int64_t dir_sz = directory_size_bytes(target);
    std::error_code remove_ec;
    fs::remove_all(target, remove_ec);
    if (!remove_ec && dir_sz > 0) {
      reclaimed += dir_sz;
    }
  }

  return reclaimed;
}

}  // namespace dgb
