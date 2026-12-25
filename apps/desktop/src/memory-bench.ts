import { spawnSync } from "node:child_process";

export interface ProcessMemInfo {
  pid: number;
  ppid: number;
  rssKb: number;
  cpuPct: number;
  command: string;
  role: string;
}

export interface TreeMemorySnapshot {
  timestamp: number;
  rootPid: number;
  processCount: number;
  totalRssMb: number;
  /** macOS Activity Monitor equivalent (dirty + compressed, excludes shared framework double-counting) */
  totalFootprintMb: number | null;
  processes: ProcessMemInfo[];
}

function classifyRole(cmd: string): string {
  if (cmd.includes("--type=renderer")) return "Renderer";
  if (cmd.includes("--type=gpu-process")) return "GPU";
  if (cmd.includes("--type=utility")) {
    const m = cmd.match(/--utility-sub-type=([^\s]+)/);
    return m ? `Utility(${m[1]!.split(".").pop()})` : "Utility";
  }
  if (cmd.includes("Helper")) return "Helper";
  return "Browser(Main)";
}

/** Collects rootPid and all descendant PIDs on macOS/Linux/Windows. */
export function sampleProcessTree(rootPid: number): TreeMemorySnapshot {
  if (process.platform === "win32") {
    const ps = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", timeout: 4000 }
    );
    if (ps.status === 0 && ps.stdout.trim()) {
      try {
        const parsed = JSON.parse(ps.stdout) as
          | Array<{ ProcessId: number; ParentProcessId: number; WorkingSetSize: number; CommandLine: string | null }>
          | { ProcessId: number; ParentProcessId: number; WorkingSetSize: number; CommandLine: string | null };
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        const included = new Set<number>([rootPid]);
        let added = true;
        while (added) {
          added = false;
          for (const r of rows) {
            if (included.has(r.ParentProcessId) && !included.has(r.ProcessId)) {
              included.add(r.ProcessId);
              added = true;
            }
          }
        }
        const tree: ProcessMemInfo[] = rows
          .filter((r) => included.has(r.ProcessId))
          .map((r) => ({
            pid: r.ProcessId,
            ppid: r.ParentProcessId,
            rssKb: Math.round((r.WorkingSetSize ?? 0) / 1024),
            cpuPct: 0,
            command: r.CommandLine ?? "",
            role: classifyRole(r.CommandLine ?? ""),
          }));
        const totalRssKb = tree.reduce((acc, p) => acc + p.rssKb, 0);
        return {
          timestamp: Date.now(),
          rootPid,
          processCount: tree.length,
          totalRssMb: Number((totalRssKb / 1024).toFixed(1)),
          totalFootprintMb: null,
          processes: tree,
        };
      } catch {
        // Fallback below
      }
    }
    return {
      timestamp: Date.now(),
      rootPid,
      processCount: 1,
      totalRssMb: 0,
      totalFootprintMb: null,
      processes: [],
    };
  }

  const ps = spawnSync("ps", ["-axo", "pid=,ppid=,rss=,%cpu=,command="], {
    encoding: "utf8",
  });
  if (ps.status !== 0) {
    throw new Error(`ps failed: ${ps.stderr}`);
  }

  const all: Array<{ pid: number; ppid: number; rssKb: number; cpuPct: number; command: string }> = [];
  for (const line of ps.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
    if (!m) continue;
    all.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssKb: Number(m[3]),
      cpuPct: Number(m[4]),
      command: m[5]!,
    });
  }

  const included = new Set<number>([rootPid]);
  let added = true;
  while (added) {
    added = false;
    for (const p of all) {
      if (included.has(p.ppid) && !included.has(p.pid)) {
        included.add(p.pid);
        added = true;
      }
    }
  }

  const tree: ProcessMemInfo[] = all
    .filter((p) => included.has(p.pid))
    .map((p) => ({
      ...p,
      role: classifyRole(p.command),
    }));

  const totalRssKb = tree.reduce((acc, p) => acc + p.rssKb, 0);

  let totalFootprintMb: number | null = null;
  if (process.platform === "darwin" && tree.length > 0) {
    // Try macOS `footprint` (non-privileged works for our own child processes)
    let sumMb = 0;
    let ok = true;
    for (const p of tree) {
      const vm = spawnSync("vmmap", ["--summary", String(p.pid)], {
        encoding: "utf8",
        timeout: 3000,
      });
      if (vm.status !== 0) {
        ok = false;
        break;
      }
      const match = vm.stdout.match(/Physical footprint:\s+([\d.]+)([KMG])/i);
      if (!match) {
        ok = false;
        break;
      }
      const val = Number(match[1]);
      const unit = match[2]!.toUpperCase();
      if (unit === "K") sumMb += val / 1024;
      else if (unit === "M") sumMb += val;
      else if (unit === "G") sumMb += val * 1024;
    }
    if (ok) {
      totalFootprintMb = Number(sumMb.toFixed(1));
    }
  }

  return {
    timestamp: Date.now(),
    rootPid,
    processCount: tree.length,
    totalRssMb: Number((totalRssKb / 1024).toFixed(1)),
    totalFootprintMb,
    processes: tree,
  };
}

export function formatSnapshot(snap: TreeMemorySnapshot): string {
  const lines = [
    `Processes: ${snap.processCount} | Total RSS: ${snap.totalRssMb.toFixed(1)} MB` +
      (snap.totalFootprintMb !== null
        ? ` | Real PhysFootprint (Activity Monitor): ${snap.totalFootprintMb.toFixed(1)} MB`
        : ""),
  ];
  for (const p of snap.processes) {
    lines.push(
      `  - PID ${String(p.pid).padEnd(6)} ${p.role.padEnd(28)} RSS=${(p.rssKb / 1024)
        .toFixed(1)
        .padStart(6)} MB  CPU=${p.cpuPct.toFixed(1)}%`
    );
  }
  return lines.join("\n");
}
