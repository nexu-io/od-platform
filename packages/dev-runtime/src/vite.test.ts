import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createLogger, createServer } from "vite";
import { expect, test, vi } from "vitest";
import manifest from "../../../fixtures/product-alpha/open-design.json" with { type: "json" };
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { odDevShell } from "./vite.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  realpath: (path: string) => Promise.resolve(path),
  readFile: () => Promise.resolve("<!doctype html>"),
}));

vi.mock("./shell-meta.ts", () => {
  const offer = { specVersion: "1", capabilities: [] };
  return {
    readShellMeta: () => ({
      devRuntimeVersion: "0.1.0-alpha.0",
      contractsVersion: "0.1.0-alpha.1",
      offer,
      offerWithProductService: offer,
    }),
  };
});

function writeManifest(path: string, capabilities: string[]) {
  writeFileSync(path, JSON.stringify({ ...manifest, od: { ...manifest.od, capabilities } }));
}

function createStrictServer(root: string, customLogger = createLogger("silent")) {
  return createServer({
    root,
    configFile: false,
    customLogger,
    plugins: [odDevShell({ entry: "/src/app.tsx", strictNegotiation: true })],
    server: { host: "127.0.0.1", port: 0, watch: null, ws: false },
  });
}

test("strict negotiation rejects startup for an incompatible manifest", async () => {
  using dir = tempDirectory("od-dev-runtime-test-");
  writeManifest(join(dir.path, "open-design.json"), ["missing-cap@9"]);

  await expect(createStrictServer(dir.path)).rejects.toThrow(/missing-cap@9/);
});

test("strict negotiation logs a failed manifest edit and closes the server", async () => {
  using dir = tempDirectory("od-dev-runtime-test-");
  const root = realpathSync(dir.path);
  const path = join(root, "open-design.json");
  writeManifest(path, []);
  const logger = createLogger("silent");
  const logError = vi.spyOn(logger, "error");
  const server = await createStrictServer(root, logger);
  const exitCode = process.exitCode;
  try {
    await server.listen();
    expect(server.httpServer?.listening).toBe(true);
    const close = vi.spyOn(server, "close");
    const send = vi.spyOn(server.ws, "send");
    writeManifest(path, ["missing-cap@9"]);

    expect(() => server.watcher.emit("all", "change", path)).not.toThrow();
    expect(logError).toHaveBeenCalledWith(expect.stringContaining("missing-cap@9"));
    expect(process.exitCode).toBe(1);
    expect(close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    await close.mock.results[0]?.value;
    expect(server.httpServer?.listening).toBe(false);
  } finally {
    process.exitCode = exitCode;
    await server.close();
  }
});
