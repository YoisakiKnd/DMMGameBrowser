import {
  buildDmmShellStripCss,
  DEFAULT_MEMORY_PROFILE,
  decryptSyncPayload,
  encryptSyncPayload,
  type SyncPayload,
} from "@dgb/shared-ts";
import { NativeCore } from "./ffi/core";

async function main() {
  const core = new NativeCore();
  try {
    console.log(`[DGB Desktop] Bun ${Bun.version} <-> C++ core v${NativeCore.version}`);
    console.log(`[DGB Desktop] Loaded shared lib: ${NativeCore.libraryPath}`);

    const sampleUrls = [
      "https://pc-play.games.dmm.co.jp/play/example/",
      "https://osapi.dmm.com/gadgets/ifr?aid=999",
      "https://ad.dmm.co.jp/banner/top",
      "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
    ];

    console.log("\n[Ad-block hot-path via bun:ffi -> C++20]");
    for (const url of sampleUrls) {
      console.log(`  ${core.shouldBlockUrl(url) ? "BLOCK" : "ALLOW"}  ${url}`);
    }

    console.log("\n[Cookie sync allowlist via C++20]");
    for (const domain of [".dmm.co.jp", "accounts.dmm.com", "ad.dmm.co.jp", "doubleclick.net"]) {
      console.log(`  ${core.isSyncableCookieDomain(domain) ? "SYNC " : "SKIP "}  ${domain}`);
    }

    const payload: SyncPayload = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      deviceId: "macbook-air-m-series",
      games: [
        {
          id: "sample-game",
          title: "Sample DMM Game",
          platform: "dmm",
          playUrl: "https://pc-play.games.dmm.co.jp/play/example/",
          viewport: { width: 1280, height: 720 },
          updatedAt: Date.now(),
        },
      ],
      cookies: [
        {
          name: "age_check_done",
          value: "1",
          domain: ".dmm.co.jp",
          path: "/",
          expiresUnix: 0,
          secure: true,
          httpOnly: false,
          sameSite: "None",
          updatedAt: Date.now(),
        },
      ],
      memoryProfile: DEFAULT_MEMORY_PROFILE,
    };

    const envelope = await encryptSyncPayload(payload, "demo-passphrase");
    const roundtrip = await decryptSyncPayload(envelope, "demo-passphrase");
    console.log(
      `\n[E2E Sync Check] Encrypted (${envelope.alg}) & decrypted ${roundtrip.games.length} game(s), ${roundtrip.cookies.length} cookie(s).`
    );
    console.log(
      `[Shell Strip CSS] Generated ${buildDmmShellStripCss().length} bytes of game-only viewport CSS.`
    );
  } finally {
    core.destroy();
  }
}

await main();
