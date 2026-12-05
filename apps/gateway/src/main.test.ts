import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const main = fileURLToPath(new URL("main.ts", import.meta.url));

interface Run {
  /** Exit code; null when the gateway started listening and the test stopped it. */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Starts the gateway with `PORT` set to `port`; stops it once it listens. */
async function startWithPort(port: string): Promise<Run> {
  const child = spawn(process.execPath, [main], {
    // Only PORT: the gateway reads nothing else it needs here, and an outer OD_REGISTRY_PATH
    // must not leak in.
    env: { PORT: port },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    if (stdout.includes("listening")) child.kill();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const timer = setTimeout(() => child.kill(), 5_000);
  const [code] = (await once(child, "exit")) as [number | null];
  clearTimeout(timer);
  return { code, stdout, stderr };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (typeof address !== "object" || address === null) throw new Error("no port");
  return address.port;
}

describe("gateway startup: PORT", () => {
  it.each(["", "abc", "0", "65536", "80.5", "8080 ", "0x50", "-1", "08080"])(
    "refuses PORT=%j with one line and exit code 1, without listening",
    async (value) => {
      const run = await startWithPort(value);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(
        `od-platform gateway: PORT must be an integer from 1 to 65535, got ${JSON.stringify(value)}\n`,
      );
      expect(run.code).toBe(1);
    },
  );

  it("listens on a valid PORT", async () => {
    const port = await freePort();
    const run = await startWithPort(String(port));
    expect(run.stdout).toBe(`od-platform gateway listening on http://localhost:${port}\n`);
    expect(run.stderr).toBe("");
  });
});
