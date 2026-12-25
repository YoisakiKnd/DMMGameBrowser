import http from "node:http";
import net from "node:net";
import type { SplitProxySettings } from "../store/db";
import type { NativeCore } from "../ffi/core";

export interface SplitProxyStats {
  running: boolean;
  listenUrl: string | null;
  listenPort: number | null;
  upstreamUrl: string;
  dmmOnly: boolean;
  proxiedRequests: number;
  directRequests: number;
  blockedRequests: number;
  activeTunnels: number;
}

const DEFAULT_DMM_DOMAINS = ["dmm.com", "dmm.co.jp"];

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

export function hostMatchesSuffix(host: string, suffix: string): boolean {
  const h = normalizeHost(host);
  const s = normalizeHost(suffix);
  if (!h || !s) return false;
  return h === s || h.endsWith(`.${s}`);
}

export function isLoopbackHost(host: string): boolean {
  const h = normalizeHost(host);
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

/**
 * Opens a TCP tunnel to (targetHost, targetPort) through an upstream HTTP CONNECT
 * or SOCKS5 proxy, using domain-name addressing (ATYP=0x03) for SOCKS5 to avoid DNS leaks.
 */
function dialViaUpstream(
  upstreamUrl: string,
  targetHost: string,
  targetPort: number,
  timeoutMs = 10_000
): Promise<net.Socket> {
  return new Promise((resolveSocket, rejectSocket) => {
    let parsed: URL;
    try {
      parsed = new URL(upstreamUrl);
    } catch {
      rejectSocket(new Error(`Invalid upstream proxy URL: ${upstreamUrl}`));
      return;
    }

    const protocol = parsed.protocol.toLowerCase();
    const proxyHost = parsed.hostname;
    const proxyPort =
      Number(parsed.port) ||
      (protocol.startsWith("socks") ? 1080 : protocol === "https:" ? 443 : 8080);

    const socket = net.connect({ host: proxyHost, port: proxyPort });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);
    socket.setTimeout(timeoutMs);

    const fail = (err: Error) => {
      socket.destroy();
      rejectSocket(err);
    };

    socket.once("error", fail);
    socket.once("timeout", () => fail(new Error("Upstream proxy connection timed out")));

    if (protocol === "http:" || protocol === "https:") {
      socket.once("connect", () => {
        const headers = [
          `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
          `Host: ${targetHost}:${targetPort}`,
          "Proxy-Connection: Keep-Alive",
        ];
        if (parsed.username || parsed.password) {
          const auth = Buffer.from(
            `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
          ).toString("base64");
          headers.push(`Proxy-Authorization: Basic ${auth}`);
        }
        socket.write(headers.join("\r\n") + "\r\n\r\n");

        let responseBuf = Buffer.alloc(0);
        const onData = (chunk: Buffer) => {
          responseBuf = Buffer.concat([responseBuf, chunk]);
          const headerEnd = responseBuf.indexOf("\r\n\r\n");
          if (headerEnd === -1) {
            if (responseBuf.length > 16384) {
              socket.off("data", onData);
              fail(new Error("Upstream proxy response header too large"));
            }
            return;
          }

          socket.off("data", onData);
          const headerText = responseBuf.subarray(0, headerEnd).toString("utf8");
          const statusLine = headerText.split("\r\n")[0] ?? "";
          if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
            fail(new Error(`Upstream HTTP CONNECT rejected: ${statusLine}`));
            return;
          }

          socket.setTimeout(0);
          socket.off("error", fail);
          const leftover = responseBuf.subarray(headerEnd + 4);
          if (leftover.length > 0) {
            socket.unshift(leftover);
          }
          resolveSocket(socket);
        };

        socket.on("data", onData);
      });
      return;
    }

    if (protocol === "socks5:" || protocol === "socks5h:") {
      const hasAuth = Boolean(parsed.username || parsed.password);
      let stage: "greeting" | "auth" | "connect" = "greeting";
      let buf = Buffer.alloc(0);

      const sendConnect = () => {
        const hostBytes = Buffer.from(targetHost, "utf8");
        if (hostBytes.length > 255) {
          fail(new Error("Target hostname exceeds SOCKS5 limit"));
          return;
        }
        const req = Buffer.alloc(7 + hostBytes.length);
        req[0] = 0x05; // VER
        req[1] = 0x01; // CMD: CONNECT
        req[2] = 0x00; // RSV
        req[3] = 0x03; // ATYP: DOMAINNAME
        req[4] = hostBytes.length;
        hostBytes.copy(req, 5);
        req.writeUInt16BE(targetPort, 5 + hostBytes.length);
        stage = "connect";
        socket.write(req);
      };

      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);

        if (stage === "greeting") {
          if (buf.length < 2) return;
          const ver = buf[0];
          const method = buf[1];
          buf = buf.subarray(2);
          if (ver !== 0x05 || method === 0xff) {
            socket.off("data", onData);
            fail(new Error("Upstream SOCKS5 rejected auth method"));
            return;
          }
          if (method === 0x02) {
            const u = Buffer.from(decodeURIComponent(parsed.username), "utf8");
            const p = Buffer.from(decodeURIComponent(parsed.password), "utf8");
            const authReq = Buffer.alloc(3 + u.length + p.length);
            authReq[0] = 0x01;
            authReq[1] = u.length;
            u.copy(authReq, 2);
            authReq[2 + u.length] = p.length;
            p.copy(authReq, 3 + u.length);
            stage = "auth";
            socket.write(authReq);
          } else {
            sendConnect();
          }
          return;
        }

        if (stage === "auth") {
          if (buf.length < 2) return;
          const status = buf[1];
          buf = buf.subarray(2);
          if (status !== 0x00) {
            socket.off("data", onData);
            fail(new Error("Upstream SOCKS5 authentication failed"));
            return;
          }
          sendConnect();
          return;
        }

        if (stage === "connect") {
          if (buf.length < 4) return;
          if (buf[0] !== 0x05 || buf[1] !== 0x00) {
            socket.off("data", onData);
            fail(new Error(`Upstream SOCKS5 CONNECT failed with reply 0x${buf[1]?.toString(16)}`));
            return;
          }
          const atyp = buf[3];
          let replyLen = 0;
          if (atyp === 0x01) replyLen = 4 + 4 + 2;
          else if (atyp === 0x04) replyLen = 4 + 16 + 2;
          else if (atyp === 0x03) {
            if (buf.length < 5) return;
            replyLen = 4 + 1 + buf[4]! + 2;
          } else {
            socket.off("data", onData);
            fail(new Error(`Unknown SOCKS5 ATYP: ${atyp}`));
            return;
          }
          if (buf.length < replyLen) return;

          socket.off("data", onData);
          socket.setTimeout(0);
          socket.off("error", fail);
          const leftover = buf.subarray(replyLen);
          if (leftover.length > 0) {
            socket.unshift(leftover);
          }
          resolveSocket(socket);
        }
      };

      socket.on("data", onData);
      socket.once("connect", () => {
        const methods = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
        socket.write(methods);
      });
      return;
    }

    fail(new Error(`Unsupported upstream proxy protocol: ${protocol}`));
  });
}

function dialDirect(targetHost: string, targetPort: number, timeoutMs = 10_000): Promise<net.Socket> {
  return new Promise((resolveSocket, rejectSocket) => {
    const socket = net.connect({ host: targetHost, port: targetPort });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);
    socket.setTimeout(timeoutMs);
    const fail = (err: Error) => {
      socket.destroy();
      rejectSocket(err);
    };
    socket.once("error", fail);
    socket.once("timeout", () => fail(new Error("Direct connection timed out")));
    socket.once("connect", () => {
      socket.setTimeout(0);
      socket.off("error", fail);
      resolveSocket(socket);
    });
  });
}

export class DmmSplitProxy {
  private server: http.Server | null = null;
  private actualPort: number | null = null;
  private proxiedRequests = 0;
  private directRequests = 0;
  private blockedRequests = 0;
  private activeTunnels = 0;

  constructor(
    private settings: SplitProxySettings,
    private readonly core: NativeCore
  ) {}

  updateSettings(next: SplitProxySettings): void {
    this.settings = { ...next, extraProxyDomains: [...next.extraProxyDomains] };
  }

  shouldUseUpstream(host: string): boolean {
    if (!this.settings.enabled || !this.settings.upstreamUrl.trim()) return false;
    if (isLoopbackHost(host)) return false;
    if (!this.settings.dmmOnly) return true;

    const suffixes = [...DEFAULT_DMM_DOMAINS, ...this.settings.extraProxyDomains];
    return suffixes.some((suffix) => hostMatchesSuffix(host, suffix));
  }

  private isBlocked(urlOrHost: string): boolean {
    if (!this.settings.blockAdsInProxy) return false;
    const candidate = urlOrHost.includes("://") ? urlOrHost : `https://${urlOrHost}/`;
    return this.core.shouldBlockUrl(candidate);
  }

  async start(portOverride?: number): Promise<number> {
    if (this.server && this.actualPort !== null) {
      return this.actualPort;
    }

    const listenPort = portOverride ?? this.settings.listenPort;
    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    server.on("connect", (req, clientSocket, head) => {
      void this.handleConnect(req, clientSocket as net.Socket, head);
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(listenPort, "127.0.0.1", () => {
        server.off("error", rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to resolve split proxy bound port");
    }

    this.server = server;
    this.actualPort = addr.port;
    return addr.port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    this.actualPort = null;
    await new Promise<void>((resolveClose) => s.close(() => resolveClose()));
  }

  getStats(): SplitProxyStats {
    return {
      running: this.server !== null,
      listenUrl: this.actualPort !== null ? `http://127.0.0.1:${this.actualPort}` : null,
      listenPort: this.actualPort,
      upstreamUrl: this.settings.upstreamUrl,
      dmmOnly: this.settings.dmmOnly,
      proxiedRequests: this.proxiedRequests,
      directRequests: this.directRequests,
      blockedRequests: this.blockedRequests,
      activeTunnels: this.activeTunnels,
    };
  }

  private async handleConnect(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): Promise<void> {
    const authority = req.url ?? "";
    const lastColon = authority.lastIndexOf(":");
    const host = lastColon > 0 ? authority.slice(0, lastColon) : authority;
    const port = lastColon > 0 ? Number(authority.slice(lastColon + 1)) || 443 : 443;

    if (this.isBlocked(host)) {
      this.blockedRequests++;
      clientSocket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      clientSocket.end();
      return;
    }

    const useUpstream = this.shouldUseUpstream(host);
    if (useUpstream) this.proxiedRequests++;
    else this.directRequests++;

    let remoteSocket: net.Socket;
    try {
      remoteSocket = useUpstream
        ? await dialViaUpstream(this.settings.upstreamUrl, host, port)
        : await dialDirect(host, port);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Bad Gateway";
      clientSocket.write(`HTTP/1.1 502 Bad Gateway\r\nX-DGB-Error: ${msg}\r\n\r\n`);
      clientSocket.destroy();
      return;
    }

    this.activeTunnels++;
    let decremented = false;
    const cleanup = () => {
      if (!decremented) {
        decremented = true;
        this.activeTunnels = Math.max(0, this.activeTunnels - 1);
      }
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!remoteSocket.destroyed) remoteSocket.destroy();
    };

    clientSocket.setNoDelay(true);
    clientSocket.setKeepAlive(true, 15_000);
    clientSocket.once("error", cleanup);
    clientSocket.once("close", cleanup);
    remoteSocket.once("error", cleanup);
    remoteSocket.once("close", cleanup);

    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) {
      remoteSocket.write(head);
    }
    remoteSocket.pipe(clientSocket);
    clientSocket.pipe(remoteSocket);
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const rawUrl = req.url ?? "/";
    let targetUrl: URL;
    try {
      targetUrl = rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? new URL(rawUrl)
        : new URL(rawUrl, `http://${req.headers.host ?? "localhost"}`);
    } catch {
      res.writeHead(400);
      res.end("Bad proxy request URL");
      return;
    }

    if (this.isBlocked(targetUrl.toString())) {
      this.blockedRequests++;
      res.writeHead(403, { "X-DGB-Blocked": "1" });
      res.end("Blocked by DMMGameBrowser C++ AdBlocker");
      return;
    }

    const host = targetUrl.hostname;
    const port = Number(targetUrl.port) || 80;
    const useUpstream = this.shouldUseUpstream(host);
    if (useUpstream) this.proxiedRequests++;
    else this.directRequests++;

    try {
      const upstream = useUpstream
        ? await dialViaUpstream(this.settings.upstreamUrl, host, port)
        : await dialDirect(host, port);

      const pathWithQuery = `${targetUrl.pathname}${targetUrl.search}`;
      const headerLines: string[] = [
        `${req.method ?? "GET"} ${pathWithQuery} HTTP/1.1`,
      ];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i]!;
        const val = req.rawHeaders[i + 1]!;
        if (key.toLowerCase() === "proxy-connection" || key.toLowerCase() === "connection") {
          continue;
        }
        headerLines.push(`${key}: ${val}`);
      }
      headerLines.push("Connection: close");
      upstream.write(headerLines.join("\r\n") + "\r\n\r\n");
      req.pipe(upstream);

      const clientSock = res.socket;
      if (clientSock) {
        upstream.pipe(clientSock);
        upstream.once("error", () => clientSock.destroy());
        clientSock.once("error", () => upstream.destroy());
      } else {
        upstream.destroy();
      }
    } catch (err) {
      res.writeHead(502);
      res.end(`Split proxy error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
