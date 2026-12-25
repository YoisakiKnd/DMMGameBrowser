#pragma once

#include <functional>
#include <string>
#include <vector>

#include "dgb/cookie_policy.hpp"

namespace dgb::cef {

/**
 * Exports all allowlisted DMM/FANZA cookies from the global CefCookieManager
 * to a standard JSON array file (matching @dgb/shared-ts CookieItem[]),
 * then invokes on_complete(exported_count) on the CEF UI thread.
 */
void export_syncable_cookies_async(const std::string& output_json_path,
                                   std::function<void(int)> on_complete);

/**
 * Imports cookies from a standard JSON array file (filtering through
 * CookiePolicy::is_syncable_domain) into the global CefCookieManager,
 * flushes the backing store to disk, then invokes on_complete(imported_count)
 * on the CEF UI thread.
 */
void import_syncable_cookies_async(const std::string& input_json_path,
                                   std::function<void(int)> on_complete);

}  // namespace dgb::cef
