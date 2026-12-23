import { spawnSync } from "node:child_process";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  client,
  productionFixture,
  siteUpstream,
} from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";

const flags = { forward: true, motion: false, game: false };
const design = "OD_DESIGN_UPSTREAM_URL";
const tv = "OD_OPENTV_UPSTREAM_URL";
afterEach(() => vi.unstubAllEnvs());

it.each([design, tv])("rejects invalid %s before listening", (name) => {
  for (const value of [
    "",
    "not a url",
    "ftp://service",
    "https://user:pass@service",
    "http://service/api",
    "http://service/..",
    "http://service?",
    "http://service#",
    "http://service:0",
    "http://service:65536",
    "http://service\\",
    " https://service",
    "https://apps.open-design.ai",
    "http://8.8.8.8",
    "http://bad..svc.cluster.local",
  ]) {
    vi.stubEnv(name, value);
    expect(readProductionSite).toThrow(name);
  }
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("main.ts", import.meta.url))], {
    env: { [name]: "http://service/path" },
    timeout: 10000,
    encoding: "utf8",
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain(name);
  expect(child.stdout).not.toContain("listening");
});

it("accepts clean internal HTTP and HTTPS service origins", () => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", "127.0.0.1/32");
  const first = "http://opendesign-api.open-design.svc.cluster.local:4173";
  const second = "https://opentv-api.open-design.svc.cluster.local";
  vi.stubEnv(design, first);
  vi.stubEnv(tv, second + "/");
  const services = readProductionSite()?.upstreams;
  expect(services?.design?.origin).toBe(first);
  expect(services?.opentv?.origin).toBe(second);
});

it("preserves original ownership when neither service is configured", async () => {
  using gateway = await productionFixture(flags);
  for (const path of [
    "/api/design",
    "/api/opentv/stream",
    "/api/internal/session",
    "/opentv-app/",
  ]) {
    const reply = await gateway.read(path);
    expect(reply.headers["x-original"]).toBe("1");
    expect(reply.headers["cache-control"]).toBeUndefined();
    expect(reply.body).toBe(path);
  }
});

it("routes exact API segments, preserving raw targets and browser headers", async () => {
  const cookies = ["od=first; HttpOnly", "tv=second; Secure"];
  const seen: IncomingMessage[] = [];
  using first = await siteUpstream((req, res) => {
    seen.push(req);
    res
      .writeHead(201, {
        "set-cookie": cookies,
        "cache-control": "public",
        "cdn-cache-control": "max-age=3600",
        "cloudflare-cdn-cache-control": "public",
        "surrogate-control": "public",
        "access-control-allow-origin": req.headers.origin,
        "x-od-request-id": "spoof",
      })
      .end(req.url);
  });
  using second = await siteUpstream((req, res) => res.writeHead(202).end(req.url));
  vi.stubEnv(design, first.address.origin);
  vi.stubEnv(tv, second.address.origin);
  using gateway = await productionFixture(flags);
  const browser = {
    origin: "https://apps.open-design.ai",
    cookie: "session=a; lang=en",
    "access-control-request-method": "PUT",
    "access-control-request-headers": "x-csrf",
  };
  for (const suffix of ["", "/files/a%2Fb?tag=one+two&tag=%2b&&empty=&q=?"]) {
    const path = "/api/design" + suffix;
    const reply = await gateway.read(
      path,
      {
        ...browser,
        "x-real-ip": "spoof",
        "x-forwarded-for": "spoof, " + client,
        "x-od-request-id": "spoof",
      },
      "OPTIONS",
    );
    expect(reply.status).toBe(201);
    expect(reply.body).toBe(path);
    const id = reply.headers["x-od-request-id"];
    expect(id).toBeTruthy();
    expect(id).not.toBe("spoof");
    expect(seen.at(-1)?.headers).toMatchObject({
      ...browser,
      host: "apps.open-design.ai",
      "x-forwarded-for": client,
      "x-real-ip": client,
      "x-od-request-id": id,
    });
    expect(reply.headers).toMatchObject({
      "set-cookie": cookies,
      "cache-control": "no-store",
      "access-control-allow-origin": browser.origin,
    });
    for (const header of ["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"])
      expect(reply.headers[header]).toBeUndefined();
    const other = await gateway.read("/api/opentv" + suffix);
    expect(other.status).toBe(202);
    expect(other.body).toBe("/api/opentv" + suffix);
    expect(other.headers["cache-control"]).toBe("no-store");
  }
  for (const path of ["/api/designer", "/api/opentv2", "/api/internals", "/opentv-app/main.js"])
    expect((await gateway.read(path)).headers["x-original"]).toBe("1");
  expect((await gateway.read("/api/design", { "x-forwarded-for": "" })).status).toBe(400);
  expect(
    (
      await gateway.read("/api/design", {
        host: "open-design-all-in-one.open-design.powerformer.net",
      })
    ).status,
  ).toBe(400);
  expect(seen).toHaveLength(2);
});

it.each([design, tv])(
  "blocks internal contracts with only %s configured, including upgrades",
  async (name) => {
    const reached = vi.fn<() => void>();
    using extra = await siteUpstream(reached);
    vi.stubEnv(name, extra.address.origin);
    using gateway = await productionFixture(flags);
    gateway.upstreamServer.on("request", reached);
    gateway.upstreamServer.on("upgrade", reached);
    for (const path of [
      "/api/internal",
      "/api/internal/session?x=y",
      "/api/%69nternal",
      "/api%2Finternal/session",
      "/api/design/../internal",
    ]) {
      const reply = await gateway.read(path);
      expect(reply.status).toBe(403);
      expect(reply.headers["x-od-request-id"]).toBeTruthy();
    }
    expect(
      (await gateway.read("/api/internal", { connection: "Upgrade", upgrade: "websocket" })).status,
    ).toBe(403);
    expect(reached).not.toHaveBeenCalled();
    const missing = name === design ? "/api/opentv" : "/api/design";
    expect((await gateway.read(missing)).body).toBe(missing);
  },
);

it("streams uploads and SSE before either side finishes, even with mounts", async () => {
  using extra = await siteUpstream((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "public" });
    req.on("data", (chunk) => res.write(chunk));
    req.on("end", () => res.end());
  });
  vi.stubEnv(tv, extra.address.origin);
  using gateway = await productionFixture({ ...flags, motion: true });
  const upload = gateway.start("/api/opentv/events", { accept: "text/event-stream" }, "POST");
  const received = once(upload, "response");
  upload.write("data: first\n\n");
  const [reply] = (await received) as [IncomingMessage];
  expect(reply.headers).toMatchObject({
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  const chunks = reply.iterator();
  expect((await chunks.next()).value.toString()).toBe("data: first\n\n");
  upload.end("data: second\n\n");
  expect(await text(chunks)).toBe("data: second\n\n");
});
