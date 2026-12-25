import type { ChildProcess } from "node:child_process";
import { sampleProcessTree, type TreeMemorySnapshot } from "../memory-bench";

export interface ShellTabInfo {
  tabId: string;
  title: string;
  url: string;
  platform: string;
  isLibrary: boolean;
  muted: boolean;
  stripShell: boolean;
  fillMode: boolean;
  detectedW: number;
  detectedH: number;
  blockedCount: number;
}

export interface ShellState {
  attached: boolean;
  pid: number | null;
  activeTabId: string;
  fullscreen: boolean;
  alwaysOnTop: boolean;
  sidebarCollapsed: boolean;
  proxyUrl: string;
  theme: "dark" | "light";
  tabs: ShellTabInfo[];
  memory: TreeMemorySnapshot | null;
  lastScreenshot: string | null;
}

type StateListener = (state: ShellState) => void;
type TabClosedListener = (tabId: string, profileDir: string) => void;
type ViewJumpListener = (view: string) => void;

export class CefShellBridge {
  private child: ChildProcess | null = null;
  private stdoutBuffer = "";
  private listeners = new Set<StateListener>();
  private tabClosedListeners = new Set<TabClosedListener>();
  private viewJumpListeners = new Set<ViewJumpListener>();

  private state: ShellState = {
    attached: false,
    pid: null,
    activeTabId: "library",
    fullscreen: false,
    alwaysOnTop: false,
    sidebarCollapsed: false,
    proxyUrl: "",
    theme: "dark",
    tabs: [
      {
        tabId: "library",
        title: "游戏库",
        url: "",
        platform: "library",
        isLibrary: true,
        muted: false,
        stripShell: false,
        fillMode: false,
        detectedW: 0,
        detectedH: 0,
        blockedCount: 0,
      },
    ],
    memory: null,
    lastScreenshot: null,
  };

  isAttached(): boolean {
    return this.child !== null && !this.child.killed && this.state.attached;
  }

  getState(sampleMemory = false): ShellState {
    if (sampleMemory && this.state.pid) {
      this.state.memory = sampleProcessTree(this.state.pid);
    }
    return {
      ...this.state,
      tabs: this.state.tabs.map((t) => ({ ...t })),
    };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onTabClosed(listener: TabClosedListener): () => void {
    this.tabClosedListeners.add(listener);
    return () => this.tabClosedListeners.delete(listener);
  }

  onViewJump(listener: ViewJumpListener): () => void {
    this.viewJumpListeners.add(listener);
    return () => this.viewJumpListeners.delete(listener);
  }

  requestLibraryViewJump(view: string): void {
    this.activateTab("library");
    for (const l of this.viewJumpListeners) l(view);
  }

  setTheme(theme: "dark" | "light"): void {
    this.state.theme = theme;
    this.notify();
  }

  attach(child: ChildProcess, onExit?: () => void): void {
    this.child = child;
    this.state.attached = true;
    this.state.pid = child.pid ?? null;

    child.stdout?.on("data", (chunk) => {
      this.stdoutBuffer += chunk.toString();
      let nl = this.stdoutBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.stdoutBuffer.slice(0, nl).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
        this.handleStdoutLine(line);
        nl = this.stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      if (text.includes("[DGB-CEF]")) {
        process.stderr.write(text);
      }
    });

    child.once("exit", () => {
      this.child = null;
      this.state.attached = false;
      this.state.pid = null;
      this.notify();
      onExit?.();
    });

    this.notify();
  }

  private handleStdoutLine(line: string): void {
    const prefix = "[DGB-SHELL] ";
    if (!line.startsWith(prefix)) {
      if (line.includes("[DGB-CEF]")) {
        process.stdout.write(`${line}\n`);
      }
      return;
    }

    try {
      const msg = JSON.parse(line.slice(prefix.length)) as {
        event: string;
        activeTabId?: string;
        fullscreen?: boolean;
        alwaysOnTop?: boolean;
        sidebarCollapsed?: boolean;
        proxyUrl?: string;
        tabs?: ShellTabInfo[];
        tabId?: string;
        detail?: string;
      };

      if (msg.event === "state") {
        this.state.activeTabId = msg.activeTabId ?? this.state.activeTabId;
        this.state.fullscreen = Boolean(msg.fullscreen);
        this.state.alwaysOnTop = Boolean(msg.alwaysOnTop);
        this.state.sidebarCollapsed = Boolean(msg.sidebarCollapsed);
        this.state.proxyUrl = msg.proxyUrl ?? "";
        if (Array.isArray(msg.tabs)) {
          this.state.tabs = msg.tabs;
        }
        this.notify();
      } else if (msg.event === "tab_closed" && msg.tabId) {
        for (const l of this.tabClosedListeners) {
          l(msg.tabId, msg.detail ?? "");
        }
      } else if (msg.event === "screenshot" && msg.detail) {
        this.state.lastScreenshot = msg.detail;
        this.notify();
      }
    } catch {
      // Ignore malformed lines
    }
  }

  private notify(): void {
    const snapshot = this.getState(false);
    for (const l of this.listeners) {
      try {
        l(snapshot);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  send(payload: Record<string, unknown>): boolean {
    if (!this.child || !this.child.stdin || this.child.killed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  openTab(params: {
    tabId: string;
    title: string;
    url: string;
    platform: string;
    profileDir: string;
    width: number;
    height: number;
    muted: boolean;
    stripShell: boolean;
  }): boolean {
    return this.send({ cmd: "open_tab", ...params });
  }

  activateTab(tabId: string): boolean {
    return this.send({ cmd: "activate_tab", tabId });
  }

  closeTab(tabId: string): boolean {
    return this.send({ cmd: "close_tab", tabId });
  }

  tabAction(tabId: string, action: string): boolean {
    return this.send({ cmd: "tab_action", tabId, action });
  }

  setProxy(proxyUrl: string): boolean {
    this.state.proxyUrl = proxyUrl;
    return this.send({ cmd: "set_proxy", proxyUrl });
  }

  toggleSidebar(): boolean {
    return this.send({ cmd: "toggle_sidebar" });
  }

  quit(): void {
    this.send({ cmd: "quit" });
  }
}
