import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { designShell, designSites } from "../../../registry/design-delivery.ts";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, it, vi, afterEach } from "vitest";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { body, documentHost } from "../../../scripts/lib/motion-release-fixture.ts";
import session from "../../../registry/game-session.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { parseRegistry } from "./registry.ts";
import { gatewayListener } from "./gateway-listener.ts";
import { designIssuer } from "./design-assertion.ts";
import { digest } from "./motion-metadata.ts";
import { initialPointer } from "./pointers/model.ts";
import { readDesignFrames, readShellHeaders } from "./env.ts";

const site = designSites[0];
const origin = "https://apps-test.powerformer.net";
const localService = "http://127.0.0.1:8540";
const local = { products: [{ name: "design", serviceUrl: localService }], home: "/design" };
const revision = "a".repeat(64);
const frame = "/api/design/__od_frame/" + revision + "/index.html";
const preview = "https://preview.example.org";
const trace = {
  traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "x-request-id": "req_client_001",
  "x-tracert-session-id": "sess_browser_1",
  "x-tracert-anonymous-id": "anon.123-456",
};

function expectTrace(req: Request, forwarded: boolean) {
  for (const [name, value] of Object.entries(trace))
    expect(req.headers.get(name)).toBe(forwarded ? value : null);
}

const catalogReads = [
  "design-systems",
  "design-systems/blue.v2",
  ...["colors", "typography", "spacing", "components"].map(
    (page) => "design-systems/blue/preview/" + page + ".html",
  ),
  "templates/portfolio/preview",
].map((tail) => "/api/design/api/design/" + tail);
const analytics = "/api/design/api/analytics/config";
const project = "/api/design/api/design/projects/p-1";
const rename = Buffer.from(JSON.stringify({ workspaceId: "team", title: "Renamed" }));

const identity = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { appUserId: "member" },
  role: "owner",
  scopes: ["projects:read", "projects:write"],
  activeWorkspaceId: "active",
  workspaces: [{ id: "active", externalWorkspaceId: "team", role: "editor" }],
};
const remote = {
  products: [
    { name: "motion", serviceUrl: session.motionService },
    { name: "design", serviceUrl: site.service, features: { platformSession: true } },
  ],
  appDelivery: ["design"],
  sharedSessionCookies: { motion: "om_session" },
  designTestPartition: site.partition,
};
afterEach(() => vi.unstubAllEnvs());
function testIssuer(root: string, name: string, localOrigin?: string) {
  const path = join(root, "private");
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const start = Math.floor(Date.now() / 1000) - 5;
  return designIssuer(
    { kid: "test", path, start: String(start), end: String(start + 600) },
    name,
    localOrigin ? "" : "test",
    localOrigin,
  );
}

async function listen(options: GatewayOptions, peer = "10.10.0.8") {
  const handle = gatewayListener(options, false);
  const server = createServer((req, res) => {
    Object.defineProperty(req.socket, "remoteAddress", { value: peer, configurable: true });
    return handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  const host = options.deployment ? new URL(origin).host : "127.0.0.1:" + address.port;
  async function call(
    path: string,
    method = "GET",
    headers: Record<string, string | string[]> = {},
    bytes?: Buffer | "stall",
  ) {
    const req = request({
      hostname: "127.0.0.1",
      port: address && typeof address !== "string" ? address.port : 0,
      method,
      path,
      headers: {
        host,
        ...(options.deployment && { "x-forwarded-proto": "https" }),
        cookie: "om_session=test; other=unused",
        ...headers,
      },
    });
    const pending = once(req, "response");
    if (bytes === "stall") req.flushHeaders();
    else req.end(bytes);
    const [res] = (await pending) as [IncomingMessage];
    const data = await buffer(res);
    if (bytes === "stall") req.destroy();
    return { status: res.statusCode, headers: res.headers, text: data.toString() };
  }
  return {
    call,
    host,
    [Symbol.dispose]() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function fixture(root: string) {
  const fingerprint = await documentHost(root);
  const descriptor = JSON.stringify({ revision });
  const metadata = {
    ...body,
    files: { ...body.files, "frame-release.json": digest(descriptor) },
    manifest: { ...body.manifest, name: "design" },
  };
  const version = digest(JSON.stringify(metadata));
  const json = JSON.stringify({ ...metadata, version });
  const pointer = {
    ...initialPointer({ environment: "test", app: "design" }),
    stable: version,
    emergencyFallback: version,
    generation: 1,
    hostFingerprint: [fingerprint],
  };
  const sent: Request[] = [];
  const send = vi.fn<(req: Request) => Promise<Response>>(async (req) => {
    if (req.url === session.motionService + "/auth/me") {
      return Response.json(identity);
    }
    sent.push(req);
    return new Response(req.method === "HEAD" ? null : "answer", {
      headers: {
        "content-type": "text/html",
        "set-cookie": "leak=x",
        "x-od-design-assertion": "leak",
        ...trace,
        "access-control-allow-origin": "*",
      },
    });
  });
  vi.stubEnv("OD_DESIGN_PREVIEW_ORIGIN", preview);
  vi.stubEnv("OD_CSP", "default-src 'self'; frame-src 'none'; connect-src 'self'");
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "1");
  const options: GatewayOptions = {
    deployment: "test",
    registry: parseRegistry(JSON.stringify(remote)),
    shellDir: root,
    designIssuer: testIssuer(root, "fixed-test"),
    designTest: async () => true,
    designFrames: new Map([[revision, version]]),
    responseHeaderHosts: new Set([new URL(origin).host]),
    shellHeaders: readShellHeaders(),
    appPointers: new Map([["design", async () => pointer]]),
    appArchive: async (assetRequest, path) =>
      path.includes("/frames/")
        ? new Response(assetRequest.method === "HEAD" ? null : path, {
            headers: { "content-type": "text/html" },
          })
        : path.endsWith("/frame-release.json")
          ? new Response(descriptor, { headers: { "content-length": String(descriptor.length) } })
          : new Response(json, { headers: { "content-length": String(Buffer.byteLength(json)) } }),
    fetch: send,
  };
  return { options, send, sent, version };
}

it("routes the documented local registry only from loopback with the fixture prefix", async () => {
  const seen: Request[] = [];
  const options = {
    registry: parseRegistry(JSON.stringify(local)),
    fetch: async (req: Request) => {
      seen.push(req);
      return Response.json({ ok: true });
    },
  };
  using server = await listen(options, "127.0.0.1");
  expect((await server.call("/__od/registry")).text).toContain('"name":"design"');
  expect(
    (await server.call(frame, "GET", { authorization: "blocked", "x-od-workspace-id": "team" }))
      .status,
  ).toBe(200);
  expect(seen[0]?.url).toBe(localService + frame);
  expect(seen[0]?.headers.get("x-forwarded-host")).toBe(server.host);
  expect(seen[0]?.headers.get("x-forwarded-proto")).toBe("http");
  for (const name of ["cookie", "authorization", "x-od-workspace-id"])
    expect(seen[0]?.headers.has(name)).toBe(false);
  expect((await server.call(frame, "GET", { host: "external.invalid" })).status).toBe(404);
  using remotePeer = await listen(options, "192.0.2.5");
  expect((await remotePeer.call(frame)).status).toBe(404);
  expect(seen).toHaveLength(1);
  for (const deployment of ["test", "prod"])
    expect(() => createGateway({ ...options, deployment })).toThrow("Design requires");
  expect(() =>
    createGateway({
      registry: { products: [{ name: "design", serviceUrl: "http://127.0.0.1.invalid:8540" }] },
    }),
  ).toThrow("Design requires");
});

it("binds raw PUT bytes, signed selectors and the once-stripped cloud path", async () => {
  using root = tempDirectory("design-cloud-");
  const { options, sent, send } = await fixture(root.path);
  using server = await listen(options);
  const target = "/api/workspaces/team/archives/blobs/" + revision + "?workspaceId=team";
  const bytes = Buffer.from([0, 255, 11]);
  const headers = {
    ...trace,
    "x-od-workspace-id": "team",
    "x-od-workspace-member-id": "member",
    "x-archive-upload-token": "upload",
    origin,
    "content-type": "application/octet-stream",
    "cf-access-jwt-assertion": "drop",
    authorization: "unused",
  };
  const result = await server.call("/api/design" + target, "PUT", headers, bytes);
  expect(result.status).toBe(200);
  const upstream = sent[0]!;
  expect(send.mock.calls[0]?.[0].headers.get("cookie")).toBe("om_session=test");
  expectTrace(upstream, true);
  for (const [probe] of send.mock.calls.slice(0, 2)) expectTrace(probe, false);
  expect(upstream.url).toBe(site.service + target);
  expect(Buffer.from(await upstream.arrayBuffer())).toEqual(bytes);
  for (const name of [
    "x-od-workspace-id",
    "x-od-workspace-member-id",
    "x-archive-upload-token",
    "origin",
  ])
    expect(upstream.headers.get(name)).toBe(headers[name as keyof typeof headers]);
  for (const name of ["authorization", "cookie", "cf-access-jwt-assertion"])
    expect(upstream.headers.has(name)).toBe(false);
  expect(claims(upstream)).toMatchObject({
    target,
    method: "PUT",
    mid: "member",
    wid: "team",
    origin,
  });
  for (const name of ["set-cookie", "x-od-design-assertion", "access-control-allow-origin"])
    expect(result.headers[name]).toBeUndefined();
  expect(result.headers["content-security-policy"]).toContain("sandbox");
  expect(result.headers["x-frame-options"]).toBe("DENY");
});

function claims(req: Request) {
  const token = req.headers.get("x-od-design-assertion")!;
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
}

it("forwards only valid correlation fields without changing the assertion digest", async () => {
  using root = tempDirectory("design-trace-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  const path = "/api/design/api/workspace/context";
  const headers = { "if-none-match": '"item"' };
  expect((await server.call(path, "GET", headers)).status).toBe(200);
  expectTrace(sent[0]!, false);
  const result = await server.call(path, "GET", {
    ...headers,
    ...trace,
    tracestate: "vendor=value",
    baggage: "private=value",
    "x-tracert-user-id": "untrusted",
    "x-od-request-id": "untrusted",
  });
  expect(result.status).toBe(200);
  const req = sent[1]!;
  expectTrace(req, true);
  expect(claims(req).headers).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(claims(req).headers).toBe(claims(sent[0]!).headers);
  for (const name of ["tracestate", "baggage", "x-tracert-user-id", "x-od-request-id"])
    expect(req.headers.has(name)).toBe(false);
  for (const name of Object.keys(trace)) expect(result.headers[name]).toBeUndefined();
});

it("discards malformed and repeated trace fields independently of the signed request", async () => {
  using root = tempDirectory("design-trace-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  async function forward(headers: Record<string, string | string[]>) {
    const result = await server.call("/api/design/auth/session", "GET", headers);
    expect(result.status).toBe(200);
    return sent.at(-1)!.headers;
  }
  for (const [name, value] of Object.entries(trace)) {
    for (const invalid of [[value, value], value + "," + value, "", "id with spaces", "a/b"]) {
      const headers = await forward({ ...trace, [name]: invalid });
      expect(headers.has(name)).toBe(false);
      const other = name === "traceparent" ? "x-request-id" : "traceparent";
      expect(headers.get(other)).toBe(trace[other]);
    }
    if (name === "traceparent") continue;
    const limit = name === "x-request-id" ? 128 : 256;
    const longest = "a".repeat(limit);
    expect((await forward({ [name]: longest })).get(name)).toBe(longest);
    expect((await forward({ [name]: longest + "b" })).has(name)).toBe(false);
  }
  for (const traceparent of [
    trace.traceparent.replace(/^00/u, "ff"),
    trace.traceparent.toUpperCase(),
    trace.traceparent.replace(/[a-f0-9]{32}/u, "0".repeat(32)),
    trace.traceparent.replace(/-[a-f0-9]{16}-/u, "-" + "0".repeat(16) + "-"),
    trace.traceparent.slice(0, -1),
    trace.traceparent + "-extra",
  ])
    expect((await forward({ traceparent })).has("traceparent")).toBe(false);
});

it("preserves overlapping prefixes, Range, workspace navigation, HEAD and PATCH", async () => {
  using root = tempDirectory("design-cloud-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  const base = "/api/design/projects/p";
  for (const target of [
    "/auth/session",
    "/auth/me",
    "/api/workspace/context",
    "/api/workspace/members/console",
    "/api/workspace/billing/preflight",
    "/api/workspace/billing/request-concurrency",
    base + "/file?path=a%2Fb&workspaceMemberId=m",
    base + "/export",
  ]) {
    expect((await server.call("/api/design" + target, "GET", { range: "bytes=1-3" })).status).toBe(
      200,
    );
    expect(sent.at(-1)?.url).toBe(site.service + target);
    expect(sent.at(-1)?.headers.get("range")).toBe("bytes=1-3");
  }
  for (const [target, method] of [
    ["/auth/logout", "POST"],
    ["/api/workspace/active", "PUT"],
  ] as const)
    expect(
      (
        await server.call(
          "/api/design" + target,
          method,
          { origin, "content-type": "application/json" },
          Buffer.from("{}"),
        )
      ).status,
    ).toBe(200);
  expect((await server.call("/api/design" + base + "/comments/c/preview", "HEAD")).status).toBe(
    200,
  );
  expect(
    (
      await server.call(
        "/api/design" + base + "/comments/batch-status",
        "PATCH",
        { origin, "content-type": "application/json" },
        Buffer.from("{}"),
      )
    ).status,
  ).toBe(200);
});

it("gates cloud and deep links and confines trusted embedding to the pinned frame", async () => {
  using root = tempDirectory("design-frames-");
  const { options, sent, version } = await fixture(root.path);
  const archive = vi.fn<NonNullable<GatewayOptions["appArchive"]>>(options.appArchive!);
  options.appArchive = archive;
  using server = await listen(options);
  const doc = await server.call("/design/projects/p/page.html", "GET", { accept: "text/html" });
  expect(doc.status).toBe(200);
  expect(doc.text).toContain(version);
  for (const name of ["content-security-policy", "content-security-policy-report-only"])
    expect(doc.headers[name]).toContain("frame-src 'self' " + preview);
  const result = await server.call(frame, "GET", trace);
  expect(result.status).toBe(200);
  expectTrace(archive.mock.calls.at(-1)![0], false);
  expect(result.headers["x-frame-options"]).toBe("SAMEORIGIN");
  expect(result.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
  expect(result.text).toBe(
    "/app-releases/test/design/" + version + "/frames/" + revision + "/index.html",
  );
  expect((await server.call(frame, "HEAD")).status).toBe(200);
  expect((await server.call(frame.replace(revision, "b".repeat(64)))).status).toBe(404);
  using unpinned = await listen({ ...options, designFrames: new Map([["d".repeat(64), version]]) });
  expect((await unpinned.call("/design", "GET", { accept: "text/html" })).status).toBe(503);
  using denied = await listen({ ...options, designTest: async () => false });
  for (const path of [frame, "/design", "/api/design/auth/session"])
    expect((await denied.call(path)).status).toBe(403);
  using untrusted = await listen(options, "192.0.2.5");
  expect((await untrusted.call(frame)).status).toBe(404);
  expect(sent).toHaveLength(0);
});

it("rejects spoofed authority, ambiguous targets and workspace substitution", async () => {
  using root = tempDirectory("design-negative-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  const path = "/api/design/api/design/workspaces/team/projects";
  for (const name of [
    "x-od-design-assertion",
    "x-od-user-id",
    "x-http-method-override",
    "x-dev-user-id",
    "x-od-game-assertion",
  ])
    expect((await server.call(path, "GET", { [name]: "spoof" })).status).toBe(400);
  for (const target of [
    "/auth/login",
    "/auth/callback",
    "/api/internal/identity",
    "/api/projects",
    "/metrics",
    "/mcp",
  ])
    expect((await server.call("/api/design" + target)).status).toBe(404);
  expect((await server.call(path, "GET", { "x-od-workspace-id": ["team", "other"] })).status).toBe(
    400,
  );
  expect((await server.call(path, "GET", { cookie: "other=x" })).status).toBe(401);
  expect((await server.call(path.replace("team", "other"))).status).toBe(403);
  expect((await server.call(path, "POST", { origin: "https://invalid.example" })).status).toBe(403);
  expect((await server.call(path, "POST", { "content-type": "text/plain", origin })).status).toBe(
    415,
  );
  for (const target of [
    path + "?workspaceId=team&workspaceId=other",
    path + "?MeThOd=POST",
    path + "?=v",
    "/api/design/../motion",
    "/api/design/%2e%2e/motion",
  ])
    expect((await server.call(target)).status).toBe(400);
  expect(
    (await server.call("/api/design/api/design/projects/p/agent-changes", "POST", { origin }))
      .status,
  ).toBe(404);
  for (const payload of [
    '{"workspaceId":"team","workspace\\u0049d":"team"}',
    '{"_method":"GET"}',
    "{",
  ]) {
    expect(
      (
        await server.call(
          path,
          "POST",
          { origin, "content-type": "application/json" },
          Buffer.from(payload),
        )
      ).status,
    ).toBe(400);
  }
  expect(sent).toHaveLength(0);
});
it("requires an isolated cloud deployment and validated preview settings", async () => {
  using root = tempDirectory("design-config-");
  const { options } = await fixture(root.path);
  for (const change of [
    { designIssuer: undefined },
    { designFrames: new Map<string, string>() },
    { registry: { ...remote, designTestPartition: designSites[1].partition } },
    { designMachine: async () => "denied" as const },
  ])
    expect(() => createGateway({ ...options, ...change })).toThrow("Design requires");
  vi.stubEnv("OD_DESIGN_PREVIEW_ORIGIN", "https://bad.invalid/path");
  expect(readShellHeaders).toThrow("canonical HTTPS");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_DESIGN_FRAME_REVISIONS", "*");
  expect(readDesignFrames).toThrow("Invalid Design");
  vi.stubEnv("OD_DESIGN_FRAME_REVISIONS", revision + "=" + revision);
  expect(readDesignFrames()).toEqual(new Map([[revision, revision]]));
});

it("dispatches the shared site before the Game fallback with an isolated shell and account", async () => {
  using root = tempDirectory("design-shared-");
  const { options, version } = await fixture(root.path);
  const shared = designSites[1];
  const authority = new URL(overlay.origin);
  const upstream: Request[] = [];
  const settings = {
    OD_TEST_SITE_HOST: authority.host,
    OD_APP_ARCHIVE_PREFIX: "app-releases/test/",
    OD_POINTER_DDB_ENABLED: "1",
    OD_POINTER_DDB_TABLE: "refly-test-od-release-pointers",
    OD_POINTER_DDB_REGION: "us-east-1",
    OD_GAME_STORAGE_ORIGIN: overlay.storage,
    OD_PRECONNECT_ORIGINS: overlay.motionPreview,
    OD_DESIGN_SIGNING_SITE: "shared-test",
  };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  const registry = {
    products: [
      { name: "game", serviceUrl: overlay.service },
      { name: "motion", serviceUrl: overlay.motion },
      { name: "design", serviceUrl: shared.service, features: { platformSession: true } },
    ],
    appDelivery: ["game", "design"],
    designTestPartition: shared.partition,
    services: { product: "/motion-api", auth: "/auth" },
    gameTestPartition: overlay.partition,
    sharedSessionCookies: { motion: "omm_session" },
  };
  const pointers = new Map(options.appPointers);
  pointers.set("game", async () => initialPointer({ environment: "test", app: "game" }));
  const input = {
    ...options,
    registry: parseRegistry(JSON.stringify(registry)),
    appPointers: pointers,
    designIssuer: testIssuer(root.path, "shared-test"),
    shellHeaders: readShellHeaders(),
    fetch: async (req: Request) => {
      upstream.push(req);
      if (req.url === overlay.service + "/auth/me") return Response.json(identity);
      if (req.url === overlay.motion + "/auth/me")
        return Response.json({ ...identity, user: { appUserId: "another" } });
      return new Response("answer", { headers: { "content-type": "text/html" } });
    },
  };
  using server = await productionFixture({ game: true, motion: true, forward: true }, input);
  const headers = { "x-forwarded-proto": "https", cookie: "om_session=test" };
  const page = await server.read("/design/project/test.html", headers);
  expect(page.status).toBe(200);
  expect(page.body).toContain(designShell + "/__od/releases/design/" + version + "/App.js");
  const publicRegistry = await server.read(designShell + "/__od/registry", headers);
  expect(JSON.parse(publicRegistry.body).products).toEqual([
    { name: "design", features: { platformSession: true } },
  ]);
  const path = "/api/design/api/workspace/context";
  expect((await server.read(path, { ...headers, ...trace })).status).toBe(200);
  expectTrace(upstream[0]!, false);
  expectTrace(upstream[1]!, true);
  expect(upstream.map((r) => r.url)).toEqual([
    overlay.service + "/auth/me",
    shared.service + "/api/workspace/context",
  ]);
  expect(
    (await server.read(path, { ...headers, cookie: "om_session=test; omm_session=other" })).status,
  ).toBe(403);
  await checkReads(
    (route, method) => server.read(route, headers, method),
    upstream,
    shared.service,
  );
  const patch = server.start(
    project,
    { ...headers, origin: authority.origin, "content-type": "application/json" },
    "PATCH",
  );
  const received = once(patch, "response");
  patch.end(rename);
  const [response] = (await received) as [IncomingMessage];
  await buffer(response);
  expect(response.statusCode).toBe(200);
  expect(claims(upstream.at(-1)!)).toMatchObject({
    method: "PATCH",
    target: "/api/design/projects/p-1",
    origin: authority.origin,
  });
  expect((await server.read("/auth/me", headers)).headers["x-original"]).toBe("1");
  expect((await server.read("/assets/design/a%2Fb", headers)).headers["x-original"]).toBe("1");
  expect((await server.read("/design/a%2Fb", headers)).status).toBe(400);
  expect((await server.read("/api/design/auth/login", headers)).status).toBe(404);
});

it("locally signs only for the configured loopback authority", async () => {
  using root = tempDirectory("design-local-cloud-");
  const target = "http://127.0.0.1:9001";
  const motion = "http://127.0.0.1:8002";
  const sent: Request[] = [];
  using server = await listen(
    {
      registry: {
        products: [
          { name: "motion", serviceUrl: motion },
          { name: "design", serviceUrl: localService, features: { platformSession: true } },
        ],
      },
      designIssuer: testIssuer(root.path, "local", target),
      designLocalFrames: "http://127.0.0.1:8444",
      fetch: async (req) => {
        sent.push(req);
        return Response.json(req.url === motion + "/auth/me" ? identity : { ok: true });
      },
    },
    "127.0.0.1",
  );
  const path = "/api/design/auth/session";
  expect((await server.call(path)).status).toBe(404);
  const headers = { host: new URL(target).host, ...trace };
  expect((await server.call(path, "GET", headers)).status).toBe(200);
  expectTrace(sent[0]!, false);
  expectTrace(sent[1]!, true);
  expect(sent.map((req) => req.url)).toEqual([motion + "/auth/me", localService + "/auth/session"]);
  expect(sent[1]?.headers.has("x-od-design-assertion")).toBe(true);
  expect((await server.call(frame, "GET", headers)).status).toBe(200);
  expectTrace(sent[2]!, false);
  expect(sent[2]?.url).toBe("http://127.0.0.1:8444" + frame);
  expect(sent[2]?.headers.get("x-forwarded-host")).toBe(new URL(target).host);
  expect(sent[2]?.headers.has("x-od-design-assertion")).toBe(false);
  expect(sent[2]?.headers.has("cookie")).toBe(false);
});

it("blocks redirects and prevents downloaded scripts from executing as same-origin resources", async () => {
  using root = tempDirectory("design-executable-");
  const sent: Request[] = [];
  const { options } = await fixture(root.path);
  using server = await listen({
    ...options,
    fetch: async (req) => {
      if (req.url === session.motionService + "/auth/me") return Response.json(identity);
      sent.push(req);
      if (req.url.endsWith("redirect")) return Response.redirect(preview);
      if (req.url.endsWith("presigned")) return Response.redirect("https://s3.example.org/file");
      return new Response("user content", { headers: { "content-type": "text/javascript" } });
    },
  });
  const file = "/api/design/api/design/projects/p/file?path=";
  for (const target of ["redirect", "presigned"]) {
    expect((await server.call(file + target, "GET", trace)).status).toBe(502);
    expect(sent.at(-1)?.redirect).toBe("manual");
  }
  expect(sent.map((req) => new URL(req.url).origin)).toEqual([site.service, site.service]);
  const download = await server.call(file + "script.js");
  expect(download.headers["content-disposition"]).toBe("attachment");
  expect(download.headers["content-type"]).toBe("application/octet-stream");
});

it("returns 404 before any lookup for Pilot and private previews", async () => {
  using root = tempDirectory("design-off-");
  const { options, send } = await fixture(root.path);
  using server = await listen(options);
  for (const [method, tail] of [
    ["POST", "preview-token"],
    ["POST", "pilot/runs"],
    ["GET", "pilot/runs/r"],
    ["POST", "pilot/runs/r/cancel"],
  ] as const) {
    expect(
      (await server.call("/api/design/api/design/projects/p/" + tail, method, { origin })).status,
    ).toBe(404);
  }
  expect(send).not.toHaveBeenCalled();
});
it("checks the session and selectors before buffering a slow upload and frees timed out quota", async () => {
  using root = tempDirectory("design-body-");
  const { options, send, sent } = await fixture(root.path);
  using server = await listen({ ...options, upstreamTimeoutMs: 1000 });
  const path = "/api/design/api/workspaces/team/archives/blobs/" + revision;
  const headers = { origin, "content-type": "application/octet-stream", "content-length": "2" };
  const stall = (extra: Record<string, string>) =>
    server.call(path, "PUT", { ...headers, ...extra }, "stall");
  expect((await stall({ cookie: "other=unused" })).status).toBe(401);
  expect((await stall({ origin: "https://wrong.invalid" })).status).toBe(403);
  expect((await stall({ "x-od-workspace-member-id": "bad id" })).status).toBe(400);
  expect((await stall({ "idempotency-key": "" })).status).toBe(400);
  expect(send).not.toHaveBeenCalled();
  expect((await stall({ "x-od-workspace-id": "other" })).status).toBe(403);
  send.mockResolvedValueOnce(Response.json({ ...identity, role: "viewer" }));
  expect((await stall({})).status).toBe(403);
  const ready = Promise.withResolvers<void>();
  send.mockImplementationOnce(async () => {
    ready.resolve();
    return Response.json(identity);
  });
  const pending = stall({});
  await ready.promise;
  const upload = () => server.call(path, "PUT", headers, Buffer.from([0, 1]));
  expect((await upload()).status).toBe(429);
  expect((await pending).status).toBe(408);
  expect((await upload()).status).toBe(200);
  expect(sent).toHaveLength(1);
});
it("allows repeated intermediary headers but rejects duplicate security and signed fields", async () => {
  using root = tempDirectory("design-proxy-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  const path = "/api/design/auth/session";
  const multiple = ["one", "two"];
  expect(
    (
      await server.call(path, "GET", {
        via: multiple,
        "x-forwarded-for": multiple,
        accept: multiple,
      })
    ).status,
  ).toBe(200);
  for (const header of [
    "range",
    "authorization",
    "idempotency-key",
    "x-od-workspace-member-id",
    "origin",
  ])
    expect((await server.call(path, "GET", { [header]: multiple })).status).toBe(400);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.headers.has("via")).toBe(false);
});
it("classifies source lookup failures as unavailable authentication", async () => {
  using root = tempDirectory("design-auth-");
  const { options, send, sent } = await fixture(root.path);
  using server = await listen(options);
  for (const error of [new Error("unavailable"), new DOMException("timeout", "TimeoutError")]) {
    send.mockRejectedValueOnce(error);
    expect(await server.call("/api/design/auth/session")).toMatchObject({
      status: 503,
      text: expect.stringContaining("AUTH_UNAVAILABLE"),
    });
  }
  expect(sent).toHaveLength(0);
});
it("rejects malformed JSON bytes and invalid local session ports", async () => {
  using root = tempDirectory("design-json-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  const bytes = Buffer.from([34, 255, 34]);
  expect(
    (
      await server.call(
        "/api/design/api/workspace/active",
        "PUT",
        { origin, "content-type": "application/json" },
        bytes,
      )
    ).status,
  ).toBe(400);
  expect(sent).toHaveLength(0);
  expect(() =>
    createGateway({
      designIssuer: testIssuer(root.path, "local", "http://127.0.0.1:8410"),
      registry: {
        products: [
          { name: "motion", serviceUrl: "http://127.0.0.1:65536" },
          { name: "design", serviceUrl: localService, features: { platformSession: true } },
        ],
      },
    }),
  ).toThrow("Invalid local Design");
});
it("sets both CSP directives on the home and SPA shell only after admission", async () => {
  using root = tempDirectory("design-csp-");
  const { options } = await fixture(root.path);
  vi.stubEnv("OD_CSP", "default-src 'none'");
  const registry = { ...remote, home: "/design/projects" };
  const settings = { ...options, registry, shellHeaders: readShellHeaders() };
  using server = await listen(settings);
  for (const path of ["/", "/motion/explore", "/design"]) {
    const page = await server.call(path, "GET", { accept: "text/html" });
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("frame-src 'self' " + preview);
    expect(page.headers["content-security-policy"]).toContain("connect-src 'self' " + preview);
  }
  using denied = await listen({ ...settings, designTest: async () => false });
  const ordinary = await denied.call("/motion/explore", "GET", { accept: "text/html" });
  expect(ordinary.headers["content-security-policy"]).not.toContain(preview);
  expect((await server.call("/motion-api/assets/design/a%2Fb")).status).toBe(200);
});

async function checkReads(
  call: (
    path: string,
    method: string,
  ) => Promise<{ headers: IncomingMessage["headers"]; status: number | undefined }>,
  sent: Request[],
  service: string,
) {
  for (const path of [...catalogReads, analytics]) {
    const result = await call(path, "GET");
    expect(result.status).toBe(200);
    expect(sent.at(-1)?.url).toBe(service + path.slice("/api/design".length));
    expect(claims(sent.at(-1)!)).toMatchObject({
      method: "GET",
      target: path.slice("/api/design".length),
    });
    const isPreview = path.includes("/preview");
    expect(result.headers["x-frame-options"]).toBe(isPreview ? "SAMEORIGIN" : "DENY");
    const policy = result.headers["content-security-policy"];
    expect(policy).toBe(
      isPreview
        ? "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
        : "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"])
      expect((await call(path, method)).status).toBe(404);
  }
}

it("signs catalog and analytics reads on the fixed site only after admission", async () => {
  using root = tempDirectory("design-fixed-");
  const { options, sent } = await fixture(root.path);
  using server = await listen(options);
  using denied = await listen({ ...options, designTest: async () => false });
  for (const path of [...catalogReads, analytics]) {
    expect((await denied.call(path)).status).toBe(403);
    expect((await server.call(path, "GET", { cookie: "other=x" })).status).toBe(401);
  }
  expect(sent).toHaveLength(0);
  await checkReads(server.call, sent, site.service);
});

it("applies project write authorization and rechecks it before signing a rename", async () => {
  using root = tempDirectory("design-rename-");
  const { options, send, sent } = await fixture(root.path);
  using server = await listen(options);
  const headers = { origin, "content-type": "application/json" };
  const patch = () => server.call(project, "PATCH", headers, rename);
  expect((await server.call(project, "PATCH")).status).toBe(403);
  expect((await server.call(project + "/rename", "PATCH", headers, rename)).status).toBe(404);
  expect((await server.call(project, "PUT", headers, rename)).status).toBe(404);
  for (const change of [{ role: "viewer" }, { scopes: ["projects:read"] }]) {
    send.mockResolvedValueOnce(Response.json({ ...identity, ...change }));
    expect((await patch()).status).toBe(403);
  }
  send
    .mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(Response.json({ ...identity, scopes: ["projects:read"] }));
  expect((await patch()).status).toBe(403);
  expect(sent).toHaveLength(0);
  expect((await patch()).status).toBe(200);
  const req = sent[0]!;
  expect(req.url).toBe(site.service + "/api/design/projects/p-1");
  expect(Buffer.from(await req.arrayBuffer())).toEqual(rename);
  expect(claims(req)).toMatchObject({
    origin,
    method: "PATCH",
    target: "/api/design/projects/p-1",
    role: "editor",
    scopes: identity.scopes,
  });
  expect(
    (await server.call(project + "/visibility", "PATCH", headers, Buffer.from("{}"))).status,
  ).toBe(200);
});

it("signs local reads and project renames and keeps unsafe paths closed", async () => {
  using root = tempDirectory("design-catalog-");
  const motion = "http://127.0.0.1:8002";
  const host = "127.0.0.1:9010";
  const headers = { host, origin: "http://" + host };
  const sent: Request[] = [];
  using server = await listen(
    {
      registry: {
        products: [
          { name: "motion", serviceUrl: motion },
          { name: "design", serviceUrl: localService, features: { platformSession: true } },
        ],
      },
      designIssuer: testIssuer(root.path, "local", headers.origin),
      fetch: async (req) => {
        sent.push(req);
        return req.url === motion + "/auth/me"
          ? Response.json(identity)
          : new Response("<p>Catalog</p>", { headers: { "content-type": "text/html" } });
      },
    },
    "127.0.0.1",
  );
  await checkReads((path, method) => server.call(path, method, headers), sent, localService);
  const patch = await server.call(
    project,
    "PATCH",
    { ...headers, "content-type": "application/json" },
    rename,
  );
  expect(patch.status).toBe(200);
  expect(claims(sent.at(-1)!)).toMatchObject({
    method: "PATCH",
    origin: headers.origin,
    target: "/api/design/projects/p-1",
  });
  const calls = sent.length;
  for (const tail of [
    "templates/a..b/preview",
    "templates/demo/preview/extra",
    "design-systems/id/preview/other.html",
    "design-systems/id/files",
    "projects/p/pilot/runs/r",
    "projects/p/mcp-tokens",
  ])
    expect((await server.call("/api/design/api/design/" + tail, "GET", headers)).status).toBe(404);
  expect(
    (await server.call("/api/design/api/design/projects/p/preview-token", "POST", headers)).status,
  ).toBe(404);
  expect(sent).toHaveLength(calls);
});
