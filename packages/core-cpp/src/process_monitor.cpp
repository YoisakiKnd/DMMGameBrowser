#include "dgb/process_monitor.hpp"

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <psapi.h>
#include <tlhelp32.h>

#include <unordered_set>
#include <vector>
#endif

namespace dgb {

ProcessTreeMem sample_process_tree_native(int64_t root_pid) {
  ProcessTreeMem out;
  if (root_pid <= 0) return out;

#if defined(_WIN32)
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) {
    return out;
  }

  struct ProcEntry {
    DWORD pid;
    DWORD ppid;
  };
  std::vector<ProcEntry> all;
  PROCESSENTRY32W pe{};
  pe.dwSize = sizeof(pe);
  if (Process32FirstW(snap, &pe)) {
    do {
      all.push_back({pe.th32ProcessID, pe.th32ParentProcessID});
    } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);

  std::unordered_set<DWORD> included;
  included.insert(static_cast<DWORD>(root_pid));
  bool changed = true;
  while (changed) {
    changed = false;
    for (const auto& p : all) {
      if (included.count(p.ppid) && !included.count(p.pid)) {
        included.insert(p.pid);
        changed = true;
      }
    }
  }

  int64_t total_kb = 0;
  int32_t alive_count = 0;
  for (DWORD pid : included) {
    HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, FALSE, pid);
    if (!hProc) {
      hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    }
    if (!hProc) continue;

    PROCESS_MEMORY_COUNTERS_EX pmc{};
    pmc.cb = sizeof(pmc);
    if (K32GetProcessMemoryInfo(hProc, reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&pmc), sizeof(pmc))) {
      // PrivateUsage closely matches Task Manager "Memory (private working set)"
      const SIZE_T bytes = pmc.WorkingSetSize > 0 ? pmc.WorkingSetSize : pmc.PrivateUsage;
      total_kb += static_cast<int64_t>(bytes / 1024);
      alive_count++;
    }
    CloseHandle(hProc);
  }

  if (alive_count > 0) {
    out.process_count = alive_count;
    out.total_rss_kb = total_kb;
  }
#else
  (void)root_pid;
#endif

  return out;
}

}  // namespace dgb
