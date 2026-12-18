import { realpathSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { text } from "node:stream/consumers";
import { join } from "node:path";
import { createLogger, createServer } from "vite";
import { expect, test, vi } from "vitest";
import manifest from "../../../fixtures/product-alpha/open-design.json" with { type: "json" };
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createLocalDesignKey } from "./index.ts";
import { odDevShell } from "./vite.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  realpath: (path: string) => Promise.resolve(path),
  readFile: () => Promise.resolve("<!doctype html>"),
}));

vi.mock("./shell-meta.ts", async () => {
  const { shellOffer } = await import("../../../apps/shell/src/shell-offer.ts");
  return {
    readShellMeta: () => ({
      devRuntimeVersion: "0.1.0-alpha.0",
      contractsVersion: "0.1.0-alpha.1",
      offer: shellOffer(),
      offerWithProductService: shellOffer("/service"),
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

test.each([
  { host: "0.0.0.0" },
  { host: true },
  { port: 5174 },
  { strictPort: false },
  { middlewareMode: true },
])("refuses a local Design listener with %j", async (change) => {
  using dir = tempDirectory("od-design-listener-");
  using key = createLocalDesignKey();
  await expect(
    createServer({
      root: dir.path,
      configFile: false,
      logLevel: "silent",
      server: {
        host: "127.0.0.1",
        port: 5173,
        strictPort: true,
        watch: null,
        ws: false,
        ...change,
      },
      plugins: [
        odDevShell({
          entry: "/shell/App.ts",
          localDesign: {
            origin: "http://127.0.0.1:5173",
            motionUrl: "http://127.0.0.1:8402",
            signing: key.signing,
          },
        }),
      ],
    }),
  ).rejects.toThrow(/Set Vite server.host/);
});

test("Game loads in the strict Vite shell without a service or synthetic session", async () => {
  using dir = tempDirectory("od-game-");
  const manifestPath = "open-design.json";
  const game = {
    ...manifest,
    name: "game",
    od: {
      ...manifest.od,
      capabilities: ["session@1", "storage@1", "chrome@1", "i18n@1"],
      optionalCapabilities: ["projects@1", "billing@1", "tracking@1", "models@1"],
    },
  };
  writeFileSync(join(dir.path, manifestPath), JSON.stringify(game));
  const server = await createServer({
    root: dir.path,
    configFile: false,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: true, watch: null, ws: false },
    plugins: [
      odDevShell({ manifestPath, entry: "/src/App.tsx", home: "/game", strictNegotiation: true }),
    ],
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing Vite port");
    const origin = "http://127.0.0.1:" + address.port;
    function read(path: string) {
      return new Promise<unknown>((resolve, reject) => {
        get(origin + path, (res) => text(res).then(JSON.parse).then(resolve, reject)).on(
          "error",
          reject,
        );
      });
    }
    expect(await read("/__od/dev/status")).toMatchObject({
      negotiation: {
        load: true,
        degraded: ["session@1", "billing@1"],
        missingOptional: ["models@1"],
      },
    });
    expect(await read("/__od/registry")).toEqual({ products: [{ name: "game" }], home: "/game" });
    expect(await read("/__od/dev/products.json")).toMatchObject({
      products: [{ entryUrl: "/src/App.tsx", manifest: { name: "game" } }],
    });
    expect(await read("/auth/me")).toEqual({ error: "product_disabled", product: "game" });
  } finally {
    await server.close();
  }
});
