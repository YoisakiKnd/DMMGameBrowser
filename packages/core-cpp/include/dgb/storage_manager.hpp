#pragma once

#include <cstdint>
#include <filesystem>

namespace dgb {

class StorageManager {
 public:
  /** Calculates total size in bytes for a directory tree (-1 if nonexistent). */
  static int64_t directory_size_bytes(const std::filesystem::path& dir);

  /**
   * Removes transient browser caches (Cache, Code Cache, GPUCache, DawnCache,
   * ShaderCache) inside a profile directory without touching IndexedDB,
   * Local Storage, or Cookies.
   */
  static int64_t clear_transient_caches(const std::filesystem::path& profile_dir);
};

}  // namespace dgb
