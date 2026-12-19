import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SHARED_BUILD_FILE, sharedSpecifiers } from "../../registry/motion-delivery.ts";
import { shellOffer } from "../../apps/shell/src/shell-offer.ts";
import { debugIdBanner } from "./symbol-manifest.ts";
import { digest, readMotionHost } from "../../apps/gateway/src/motion-metadata.ts";
import type { CurrentPointerReader } from "../../apps/gateway/src/pointers/dynamo.ts";
import type { FilePointerStore } from "../../apps/gateway/src/pointers/file.ts";
import type { GatewayRegistry } from "../../apps/gateway/src/registry.ts";

export const loading = { version: "1", html: '<div role="status">Opening…</div>', css: "" };
export const registry: GatewayRegistry = {
  motionDelivery: "import-map",
  products: [{ name: "motion", serviceUrl: "http://motion.example" }],
};
export const facade = {
  "react-router": "/assets/router-11111111.js",
  "@opendesignai/shell-sdk/react": "/assets/sdk-react-22222222.js",
  "react-dom": "/assets/dom-33333333.js",
  "react/jsx-runtime": "/assets/jsx-runtime-44444444.js",
};
export const debugId = randomUUID();
export const payload = `${debugIdBanner(debugId)}\nexport function mount() {}\n//# debugId=${debugId}\n`;
export const audio = "fixture audio";
const css = { "app.css": digest(""), "route.css": digest("") };
const route = { modules: ["App.js"], styles: Object.keys(css), preload: ["App.js"] };
export const body = {
  schema: 1,
  source: "a".repeat(40),
  entry: "App.js",
  entryStyles: ["app.css"],
  routes: { default: route, explore: route, editor: route },
  manifest: {
    specVersion: "1",
    name: "motion",
    title: "Motion",
    version: "1.0.0",
    od: {
      kind: "product",
      capabilities: ["chrome@1"],
      app: { mount: { expose: "./App", version: "1" } },
    },
  },
  files: { "App.js": digest(payload), ...css, "clip.m4a": digest(audio) },
  shared: {
    react: "^19.0.0",
    "react-dom/client": "^19.0.0",
    "react-router": "^19.0.0",
    "@opendesignai/shell-sdk/react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react/jsx-runtime": "^19.0.0",
  },
};

export async function writeJson(file: string, data: unknown) {
  await writeFile(file, JSON.stringify(data));
}

export async function artifact(
  root: string,
  metadata: typeof body & { manifest: { od: { app: { loading?: typeof loading } } } },
  content = payload,
) {
  const version = digest(JSON.stringify(metadata));
  const artifactDir = join(root, version);
  await mkdir(join(artifactDir, "files"), { recursive: true });
  await writeJson(join(artifactDir, "release.json"), { ...metadata, version });
  await writeFile(join(artifactDir, "files", "App.js"), content);
  for (const style of route.styles) await writeFile(join(artifactDir, "files", style), "");
  await writeFile(join(artifactDir, "files", "clip.m4a"), audio);
  return { version, artifactDir };
}

export async function host(
  shell: string,
  version: string,
  offering = shellOffer(),
  file = "shared-12345678.js",
) {
  const url = `/assets/${file}`;
  await mkdir(join(shell, "assets"), { recursive: true });
  await writeFile(join(shell, url), payload);
  const named: Partial<Record<(typeof sharedSpecifiers)[number], string>> = facade;
  const imports = Object.fromEntries(
    sharedSpecifiers.map((name) => [name, { url: named[name] ?? url, version }]),
  );
  const files = { [url]: digest(payload) };
  for (const href of Object.values(facade)) {
    await writeFile(join(shell, href), payload);
    files[href] = digest(payload);
  }
  const metadata = {
    schema: 1,
    imports,
    offers: { connected: offering, standalone: offering },
    files,
  };
  await writeJson(join(shell, SHARED_BUILD_FILE), {
    ...metadata,
    fingerprint: digest(JSON.stringify(metadata)),
  });
}

export async function documentHost(shellDir: string, version = "19.2.9") {
  await host(shellDir, version);
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  return readMotionHost(JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")))
    .fingerprint;
}

export function fileCurrentReader(store: FilePointerStore): CurrentPointerReader {
  return async () => {
    const { audit: _, ...current } = await store.read();
    return current;
  };
}
