import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readMotionHost } from "../apps/gateway/src/motion-metadata.ts";
import { SHARED_BUILD_FILE } from "../registry/motion-delivery.ts";
import { fileSha256 } from "./lib/gateway-inventory.ts";
import { readSymbolManifest } from "./lib/symbol-manifest.ts";

export function verifyRemoteHost(shell: string, symbols: string) {
  const host = readMotionHost(JSON.parse(readFileSync(join(shell, SHARED_BUILD_FILE), "utf8")));
  const manifest = readSymbolManifest(symbols);
  for (const [url, hash] of Object.entries(host.files)) {
    const file = url.slice(1);
    if (fileSha256(join(shell, file)) !== hash || manifest.files[file]?.jsSha256 !== hash)
      throw new Error(`Remote host bytes do not match the symbol receipt: ${url}`);
  }
}

if (import.meta.main) {
  const [shell, symbols] = process.argv.slice(2);
  if (!shell || !symbols)
    throw new Error("Usage: verify-remote-host.ts <public-dir> <private-symbols>");
  verifyRemoteHost(shell, symbols);
}
