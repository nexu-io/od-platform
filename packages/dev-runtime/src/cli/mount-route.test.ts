import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRouteWorker } from "./route-worker.ts";
import { expect, it } from "vitest";

async function checkMount(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "mount-route-"));
  try {
    const entry = join(dir, "product.mjs");
    await writeFile(
      entry,
      `export async function mount(element) {
      element.textContent = "mounted";
      ${body}
      return { unmount() { element.replaceChildren(); } };
    }`,
    );
    const manifest = {
      specVersion: "1",
      name: "demo",
      version: "1.0.0",
      od: { kind: "product" as const, capabilities: [] },
    };
    return await runRouteWorker(
      new URL("./mount-route.ts", import.meta.url),
      manifest,
      entry,
      "/demo/",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it("answers fetch and async and sync XHR offline in both cycles without leaking timers", async () => {
  const report = await checkMount(`
    const response = await fetch(new Request("https://example.invalid/items?secret=1", { method: "POST" }));
    await fetch(new Request("/override?secret"), { method: "PATCH" });
    const local = await window.fetch("local#fragment");
    if (response.status !== 503 || local.headers.get("X-OD-App-Check") !== "offline") throw Error();
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", "/async?secret");
    await new Promise(resolve => { xhr.onloadend = resolve; xhr.send(); });
    const sync = new window.XMLHttpRequest();
    sync.open("GET", "/sync", false);
    sync.send();
    if (xhr.status !== 503 || sync.status !== 503 || sync.getResponseHeader("X-OD-App-Check") !== "offline") throw Error();
  `);
  const cycle = [
    { severity: "info", method: "POST", url: "https://example.invalid/items" },
    { severity: "info", method: "PATCH", url: "http://localhost/override" },
    { severity: "info", method: "GET", url: "http://localhost/demo/local" },
    { severity: "info", method: "PUT", url: "http://localhost/async" },
    { severity: "info", method: "GET", url: "http://localhost/sync" },
  ];
  expect(report.diagnostics).toEqual([...cycle, ...cycle]);
  expect(report.ok).toBe(true);
  expect(report.checks).toContainEqual(
    expect.objectContaining({ id: "unmount.releases-timers", status: "pass" }),
  );
});

it("still fails a product that leaves its own timeout running after fetch", async () => {
  const report = await checkMount(`
    await fetch("/items");
    setTimeout(() => {}, 500);
  `);
  expect(report.ok).toBe(false);
  expect(report.checks).toContainEqual(
    expect.objectContaining({ id: "unmount.releases-timers", status: "fail" }),
  );
});

it("blocks browser connections on both the worker global and its window", async () => {
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing TCP port");
    const host = `127.0.0.1:${address.port}`;
    const report = await checkMount(`
      for (const view of [globalThis, window]) {
        const socket = new view.WebSocket("ws://${host}/socket?secret");
        const stream = new view.EventSource("http://${host}/events?secret");
        const closed = new Promise(resolve => { socket.onclose = resolve; });
        const failed = new Promise(resolve => stream.addEventListener("error", resolve));
        if (view.navigator.sendBeacon("http://${host}/beacon?secret", "body")) throw Error();
        const [event] = await Promise.all([closed, failed]);
        if (event.code !== 1006 || socket.readyState !== view.WebSocket.CLOSED ||
            stream.readyState !== view.EventSource.CLOSED) throw Error();
      }
    `);
    expect(connections).toBe(0);
    expect(report.ok).toBe(true);
    const attempts = [
      { severity: "info", method: "WebSocket", url: `ws://${host}/socket` },
      { severity: "info", method: "EventSource", url: `http://${host}/events` },
      { severity: "info", method: "POST", url: `http://${host}/beacon` },
    ];
    expect(report.diagnostics).toEqual([...attempts, ...attempts, ...attempts, ...attempts]);
  } finally {
    server.close();
  }
});

it("omits URL credentials, opaque paths, query strings and fragments", async () => {
  const report = await checkMount(`
    navigator.sendBeacon("https://user:pass@example.com/path?secret#private");
    await fetch("blob:https://user:pass@example.com/uuid?secret=1");
    await fetch("data:text/plain,private");
  `);
  expect(report.ok).toBe(true);
  const urls = ["https://example.com/path", "blob:", "data:"];
  expect(report.diagnostics.map(({ url }) => url)).toEqual([...urls, ...urls]);
});

it("bounds diagnostics during a burst of offline retries", async () => {
  const report = await checkMount(`
    for (let i = 0; i < 150; i++) await fetch("/" + "a".repeat(3000) + i);
  `);
  expect(report.ok).toBe(true);
  expect(report.diagnostics).toHaveLength(100);
  expect(report.diagnostics[0]?.url).toHaveLength(2048);
});

it("rejects invalid fetch overrides asynchronously", async () => {
  const report = await checkMount(`
    const request = new Request("/items", { method: "POST", body: "data" });
    const rejected = await fetch(request, { method: "GET" }).then(() => false, () => true);
    if (!rejected) throw Error();
  `);
  expect(report.ok).toBe(true);
});

it("retains the explanation of a shared editor listener warning", async () => {
  const report = await checkMount(`
    window.shared ??= () => {};
    window.addEventListener("textInput", window.shared, true);
  `);
  expect(report.ok).toBe(true);
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      id: "unmount.releases-listeners",
      severity: "warning",
      message: expect.stringContaining("textInput"),
    }),
  );
});

it("reports early worker exits with empty diagnostics", async () => {
  const report = await checkMount("process.exit(3);");
  expect(report).toEqual({
    route: "/demo/",
    ok: false,
    checks: [],
    diagnostics: [],
    error: "route TCK exited before reporting: 3",
  });
});

it("reports uncaught worker errors with empty diagnostics", async () => {
  const report = await checkMount('queueMicrotask(() => { throw Error("worker failed"); });');
  expect(report).toMatchObject({ ok: false, checks: [], diagnostics: [], error: "worker failed" });
});
