import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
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
      od: { kind: "product", capabilities: [] },
    };
    const worker = new Worker(new URL("./mount-route.ts", import.meta.url), {
      workerData: { manifest, entry, route: "/demo/" },
    });
    try {
      const [report] = await once(worker, "message");
      return report;
    } finally {
      await worker.terminate();
    }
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
