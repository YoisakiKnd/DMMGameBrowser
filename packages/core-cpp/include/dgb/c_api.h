#pragma once

#include <stdbool.h>
#include <stdint.h>

#if defined(_WIN32)
  #if defined(DGB_STATIC)
    #define DGB_API
  #elif defined(DGB_BUILDING_SHARED)
    #define DGB_API __declspec(dllexport)
  #else
    #define DGB_API __declspec(dllimport)
  #endif
#else
  #define DGB_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DgbEngine DgbEngine;

/** Returns semantic version string of libdgb_core. */
DGB_API const char* dgb_version(void);

/** Creates a new core engine instance with default DMM/FANZA ad-block rules. */
DGB_API DgbEngine* dgb_engine_create(void);

/** Destroys a core engine instance. */
DGB_API void dgb_engine_destroy(DgbEngine* engine);

/** Adds a host suffix to the ad/tracker blocklist (e.g. "doubleclick.net"). */
DGB_API bool dgb_add_block_domain(DgbEngine* engine, const char* domain);

/** Returns true if the URL should be blocked before establishing a connection. */
DGB_API bool dgb_should_block_url(const DgbEngine* engine, const char* url);

/** Returns true if a cookie domain belongs to the DMM/FANZA sync allowlist. */
DGB_API bool dgb_is_syncable_cookie_domain(const char* domain);

/** Returns total bytes used by an isolated profile directory (-1 on error). */
DGB_API int64_t dgb_get_profile_dir_size(const char* profile_path);

/**
 * Clears transient HTTP/GPU/Code caches inside an isolated profile directory
 * while strictly preserving IndexedDB and Local Storage game assets.
 * Returns total bytes reclaimed (-1 on error).
 */
DGB_API int64_t dgb_clear_http_cache(const char* profile_path);

/**
 * Samples total resident/working-set memory in KiB for root_pid and all its
 * descendant processes using native OS APIs (zero subprocesses, zero console
 * popups on Windows). Returns total KiB, or -1 if unavailable.
 */
DGB_API int64_t dgb_get_process_tree_rss_kb(int64_t root_pid, int32_t* out_process_count);

#ifdef __cplusplus
}
#endif
