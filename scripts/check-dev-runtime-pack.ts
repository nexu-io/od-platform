import assert from "node:assert/strict";
import { startPackedDevRuntime } from "./lib/dev-runtime-fixture.ts";

await using fixture = await startPackedDevRuntime();
const get = (path: string, init?: RequestInit) => fetch(new URL(path, fixture.origin), init);

const status = await get("/__od/dev/status");
assert.equal(status.status, 200);
const statusBody = (await status.json()) as { negotiation: { outcome: unknown } };
assert.equal(statusBody.negotiation.outcome, "load");
const registry = (await (await get("/__od/registry")).json()) as { products: unknown };
assert.deepEqual(registry.products, [{ name: "alpha", features: { sessionProbe: true } }]);

const products = (await (await get("/__od/dev/products.json")).json()) as {
  products: { manifest: { name: unknown }; entryUrl: string }[];
};
const [product] = products.products;
assert.equal(product?.manifest.name, "alpha");
assert.equal(product?.entryUrl, "/src/app.tsx");
assert.equal((await get(product.entryUrl)).status, 200);
assert.equal((await get("/src/app.css?import")).status, 200);

const nav = { headers: { accept: "text/html" } };
const page = await get("/alpha/explore?tab=demo", nav);
assert.equal(page.status, 200);
assert.equal(page.headers.get("cache-control"), "no-store");
const html = await page.text();
assert.match(html, /\/@vite\/client/);
assert.match(html, /\/@react-refresh/);
const css = /<link(?=[^>]*\bdata-od-host\b)[^>]*href="([^"]+\.css)"/.exec(html)?.[1];
assert.ok(
  css?.startsWith("/__od/shell/") && css,
  "the prebuilt shell stylesheet keeps its host marker",
);
const asset = await get(css);
assert.equal(asset.status, 200);
assert.match(asset.headers.get("content-type") ?? "", /^text\/css\b/);
assert.equal(asset.headers.get("cache-control"), "no-cache");
await asset.arrayBuffer();
const head = await get("/settings", { ...nav, method: "HEAD" });
assert.equal(head.status, 200);
assert.equal(await head.text(), "");
for (const path of [
  "/assets/missing.css",
  "/src/missing.js",
  "/__od/shell/missing.css",
  "/__od/shell/%2e%2e%2fshell-meta.json",
  "/alpha/missing.css",
]) {
  assert.equal((await get(path, nav)).status, 404, path);
}

console.log(
  "The packed dev runtime starts an external Vite server and serves the shell, metadata, and product modules.",
);
