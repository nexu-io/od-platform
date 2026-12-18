import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function localOrigin(value: string, field: string): URL {
  const url = URL.parse(value);
  if (
    !url ||
    url.origin !== value ||
    url.protocol !== "http:" ||
    !url.port ||
    url.port === "0" ||
    !["127.0.0.1", "localhost"].includes(url.hostname)
  )
    throw new Error(
      `Set ${field} to an exact HTTP loopback origin with a port, e.g. http://127.0.0.1:5173`,
    );
  return url;
}

export function createLocalDesignKey(): {
  signing: { kid: string; path: string; start: string; end: string };
  verificationKey: { kid: string; start: number; end: number; spki: string };
  dispose(): void;
  [Symbol.dispose](): void;
} {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const kid = randomUUID();
  const start = Math.floor(Date.now() / 1000) - 5;
  const end = start + 14400;
  const spki = publicKey.export({ type: "spki", format: "pem" }).toString();
  const dir = mkdtempSync(join(tmpdir(), "od-design-"));
  const path = join(dir, "signing.pem");
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return {
      signing: { kid, path, start: String(start), end: String(end) },
      verificationKey: { kid, start, end, spki },
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
