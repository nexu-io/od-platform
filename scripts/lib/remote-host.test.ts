import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import { SHARED_BUILD_FILE, sharedSpecifiers } from "../../registry/motion-delivery.ts";
import { verifyRemoteHost } from "../verify-remote-host.ts";
import { tempDirectory } from "./temp-directory.ts";

it("requires the real host metadata and every shared file to match the symbol receipt", () => {
  using temp = tempDirectory("od-test-remote-host-");
  const shell = join(temp.path, "shell");
  const symbols = join(temp.path, "symbols");
  const file = "assets/shared-12345678.js";
  const bytes = "export const fixture = true;";
  const hash = digest(bytes);
  const offer = { specVersion: "1.0", capabilities: [] };
  const body = {
    schema: 1,
    imports: Object.fromEntries(
      sharedSpecifiers.map((name) => [name, { url: "/" + file, version: "1.0.0" }]),
    ),
    offers: { connected: offer, standalone: offer },
    files: { ["/" + file]: hash },
  };
  const metadata = { ...body, fingerprint: digest(JSON.stringify(body)) };
  mkdirSync(join(shell, "assets"), { recursive: true });
  mkdirSync(symbols);
  const hostFile = join(shell, SHARED_BUILD_FILE);
  const asset = join(shell, file);
  const receipt = join(symbols, "manifest.json");
  const writeReceipt = (jsSha256: string) =>
    writeFileSync(
      receipt,
      JSON.stringify({
        schema: 1,
        release: { product: "shell" },
        files: { [file]: { jsSha256 } },
      }),
    );
  writeFileSync(hostFile, JSON.stringify(metadata));
  writeFileSync(asset, bytes);
  writeReceipt(hash);
  expect(() => verifyRemoteHost(shell, symbols)).not.toThrow();
  writeFileSync(hostFile, JSON.stringify({ ...metadata, fingerprint: "0".repeat(64) }));
  expect(() => verifyRemoteHost(shell, symbols)).toThrow("Invalid Motion host fingerprint");
  writeFileSync(hostFile, JSON.stringify(metadata));
  writeFileSync(asset, "wrong");
  expect(() => verifyRemoteHost(shell, symbols)).toThrow("Remote host bytes do not match");
  writeFileSync(asset, bytes);
  writeReceipt("0".repeat(64));
  expect(() => verifyRemoteHost(shell, symbols)).toThrow("Remote host bytes do not match");
});
