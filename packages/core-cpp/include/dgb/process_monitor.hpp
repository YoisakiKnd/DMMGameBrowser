#pragma once

#include <cstdint>

namespace dgb {

struct ProcessTreeMem {
  int32_t process_count = 0;
  int64_t total_rss_kb = -1;
};

/**
 * Native zero-subprocess process tree memory sampler.
 * - Windows: Win32 CreateToolhelp32Snapshot + K32GetProcessMemoryInfo (no PowerShell popup!)
 * - macOS / Linux: returns -1 to let upper layer use `ps`/`vmmap` or native fallback.
 */
ProcessTreeMem sample_process_tree_native(int64_t root_pid);

}  // namespace dgb
