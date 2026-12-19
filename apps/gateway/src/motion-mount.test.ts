import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer, get, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import {
  artifact,
  body,
  host,
  payload,
  writeJson,
} from "../../../scripts/lib/motion-release-fixture.ts";
import { getRequestListener } from "@hono/node-server";
import { observeRequest } from "./request-observation.ts";
import { createGateway } from "./app.ts";
import { readMotionMount, readProductionSite } from "./env.ts";
import { siteMount } from "./production-route.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";

const origin = "https://lane.example";
const mount = {
  exitOrigin: origin,
  mountBase: "/motion",
  servicePrefix: "/motion/_svc",
  shellAssetPrefix: "/motion/_shell",
  gameService: "http://game.internal",
};
const svc = origin + mount.servicePrefix;
const mediaPaths = ["/api/templates/builtin_1/poster", "/api/templates/Clip-9/preview"];
const shell = origin + mount.shellAssetPrefix;
const motion = "http://motion.internal";
const registry = {
  products: [{ name: "motion", serviceUrl: motion }],
  services: { product: "/motion-api", auth: "/auth" },
};
const cookies = "om_session=first; omm_session=second; omm_oidc_intent=choice; unrelated=other";
const identity = (account = "account", workspace = "workspace") => ({
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { appUserId: account },
  activeWorkspaceId: "local",
  workspaces: [{ id: "local", externalWorkspaceId: workspace }],
});
const headers = { cookie: cookies, origin };
const options = { registry, mount, deployment: "test" };
afterEach(() => vi.unstubAllEnvs());

it("requires the complete configuration and preserves unmounted routes and registry by default", async () => {
  expect(readMotionMount()).toBeUndefined();
  vi.stubEnv("OD_MOUNT_BASE", mount.mountBase);
  expect(() => readMotionMount()).toThrow("Motion mount requires");
  vi.stubEnv("OD_SERVICE_PREFIX", mount.servicePrefix);
  vi.stubEnv("OD_SHELL_ASSET_PREFIX", mount.shellAssetPrefix);
  vi.stubEnv("OD_EXIT_ORIGIN", origin);
  vi.stubEnv("OD_GAME_SERVICE_URL", mount.gameService);
  expect(readMotionMount()).toEqual(mount);
  vi.stubEnv("OD_EXIT_ORIGIN", origin + "/path");
  expect(() => readMotionMount()).toThrow("Motion mount requires");
  const app = createGateway({ registry, fetch: async (req) => new Response(req.url) });
  expect(await (await app.request("/__od/registry")).json()).toEqual({
    products: [{ name: "motion" }],
    services: registry.services,
  });
  expect(await (await app.request("/auth/me")).text()).toBe(motion + "/auth/me");
  expect((await app.request(shell + "/logout", { method: "POST" })).status).toBe(404);
});

it("exposes only the mount and exact discovery documents", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async (req: Request) => new Response(req.url),
  );
  const app = createGateway({ ...options, fetch: send });
  const auth = "/.well-known/oauth-authorization-server/motion/_svc";
  const resource = "/.well-known/oauth-protected-resource/motion/_svc/mcp";
  for (const path of [
    "/",
    "/api",
    "/motion-api",
    "/motionary",
    "/auth",
    "/auth/login",
    "/mcp",
    "/healthz",
    "/readyz",
    "/assets/x.js",
    "/__od/registry",
    "/oauth",
    "/ofrep/v1/evaluate/flags",
    "/.well-known",
    auth + "/",
    resource + "/extra",
    "/motion/_shell/api/projects",
  ]) {
    expect((await app.request(origin + path)).status).toBe(404);
  }
  expect(send).not.toHaveBeenCalled();
  for (const path of [auth, resource]) {
    const response = await app.request(origin + path + "?a=1", { headers });
    expect(await response.text()).toBe(motion + path + "?a=1");
    expect(send.mock.lastCall?.[0].headers.get("cookie")).toBeNull();
  }
  for (const path of ["/healthz", "/readyz", "/__od/campaigns"])
    expect((await app.request(shell + path)).status).toBe(200);
  const published = await (await app.request(shell + "/__od/registry")).json();
  expect(published).toEqual({
    products: [{ name: "motion" }],
    services: { product: "/motion/_svc/motion-api", auth: "/motion/_svc/auth" },
    mountBase: "/motion",
    servicePrefix: "/motion/_svc",
    shellAssetPrefix: "/motion/_shell",
    exitOrigin: origin,
    serviceBase: "/motion/_svc",
    defaultLocale: "zh-CN",
  });
});

it.each([undefined, "ja"] as const)(
  "uses the same mounted Motion fallback at boot and at runtime with registry locale %s",
  async (defaultLocale) => {
    using temp = tempDirectory("od-motion-locale-");
    await writeFile(
      join(temp.path, "index.html"),
      '<html><head><script id="od-initial-theme"></script></head><div id="root"></div></html>',
    );
    const app = createGateway({
      ...options,
      registry: { ...registry, ...(defaultLocale && { defaultLocale }) },
      shellDir: temp.path,
    });
    const html = await (await app.request("/motion/editor/demo")).text();
    const fallback = defaultLocale ?? "zh-CN";
    expect(html).toContain(`data-od-default-locale="${fallback}" data-od-shared-locale`);
    expect(html).toContain(`"defaultLocale":"${fallback}"`);
  },
);

it("scopes shell scripts, styles, preloads, release URLs and import maps", async () => {
  using temp = tempDirectory("od-lane-");
  const shellDir = join(temp.path, "shell");
  await host(shellDir, "19.2.9");
  const asset = "/assets/shared-12345678.js";
  await writeFile(
    join(shellDir, "index.html"),
    `<head><script src="${asset}"></script><link href="/assets/app-abcdefgh.css"></head><div id="root"></div>`,
  );
  await writeJson(join(shellDir, ".od-startup.json"), { motion: { preload: [asset] } });
  const app = createGateway({ ...options, shellDir });
  const page = await app.request("/motion");
  expect(page.headers.get("link")).toContain("/motion/_shell" + asset);
  const html = await page.text();
  expect(html).toContain('src="/motion/_shell/assets/');
  expect(html).toContain('href="/motion/_shell/assets/app-abcdefgh.css"');
  expect(html).toContain('"serviceBase":"/motion/_svc"');
  expect(html).not.toContain("game.internal");
  expect(await (await app.request(shell + asset)).text()).toBe(payload);
  const { version } = await artifact(join(temp.path, "releases"), body);
  await writeJson(join(temp.path, "pointer.json"), {
    schema: 1,
    active: version,
    audit: [
      { from: null, to: version, actor: "test", reason: "test", at: new Date().toISOString() },
    ],
  });
  const remote = createGateway({
    ...options,
    registry: { ...registry, motionDelivery: "import-map" },
    shellDir,
    motionStore: temp.path,
  });
  const doc = await (await remote.request("/motion/editor/project")).text();
  const base = mount.shellAssetPrefix + "/__od/motion/" + version + "/";
  expect(doc).toContain('"@od/motion":"' + base + 'App.js"');
  expect(doc).toContain('"styles":["' + base + 'app.css"]');
  expect(doc).not.toMatch(/"\/(?:assets|__od)\//u);
  expect(await (await remote.request(base + "App.js")).text()).toBe(payload);
  const missing = await remote.request("/motion/404");
  expect(missing.status).toBe(404);
  expect(await missing.text()).toContain('"@od/motion":"' + base + 'App.js"');
});

it("returns a shell document with the mounted Motion route status on GET and HEAD", async () => {
  using temp = tempDirectory("od-motion-documents-");
  await writeFile(join(temp.path, "index.html"), '<head></head><div id="root"></div>');
  const app = createGateway({ ...options, shellDir: temp.path });
  const missing = [
    "/motion/projects",
    "/motion/404/",
    "/motion/unknown?from=editor",
    "/motion/unknown/nested",
    "/motion/editor/id/extra",
    "/motion/pricing-extra",
  ];
  const pages = [
    "/motion",
    "/motion/?project=demo",
    "/motion/motion",
    "/motion/templates",
    "/motion/editor/project/",
    "/motion/models/vendor/model",
    "/motion/pricing?plan=monthly",
    "/motion/billing",
    "/motion/community/topic",
    "/motion/settings/account",
    "/motion/studios/game/play/42",
  ];
  for (const path of [...missing, ...pages]) {
    const url = origin + path;
    const response = await app.request(url);
    expect(response.status).toBe(missing.includes(path) ? 404 : 200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain('"serviceBase":"/motion/_svc"');
    const head = await app.request(url, { method: "HEAD" });
    expect(head.status).toBe(response.status);
    expect(await head.text()).toBe("");
  }
});

it("scopes encoded initial locale preloads only when the shell is mounted", async () => {
  using temp = tempDirectory("od-lane-locales-");
  const locales = {
    en: "/assets/en-Bg_klXJ_.js",
    ja: "/assets/ja-abcd1234.js",
    fr: "/motion/_shell/assets/fr-1234abcd.js",
  };
  const encoded = JSON.stringify(locales).replaceAll('"', "&quot;");
  const theme = `<script id="od-initial-theme" data-od-locales="${encoded}"></script>`;
  const head = `<head>${theme}<script src="/assets/app-12345678.js"></script></head>`;
  const template = `${head}<div id="root"></div>`;
  const shellDir = temp.path;
  await writeFile(join(shellDir, "index.html"), template);
  const plain = createGateway({ registry: { products: registry.products }, shellDir });
  const settings =
    '<script type="application/json" id="od-public-registry">{"products":[{"name":"motion"}]}</script>';
  expect(await (await plain.request("/motion")).text()).toBe(
    template.replace("</head>", settings + "</head>"),
  );
  const mounted = createGateway({
    ...options,
    shellDir,
    shellHeaders: { preconnectOrigins: [], originAgentCluster: false, reportShellCsp: true },
  });
  for (const path of ["/motion", "/motion/editor/project"]) {
    const html = await (await mounted.request(path)).text();
    const attribute = /data-od-locales="([^"]+)"/u.exec(html)?.[1];
    expect(JSON.parse(attribute!.replaceAll("&quot;", '"'))).toEqual({
      en: mount.shellAssetPrefix + locales.en,
      ja: mount.shellAssetPrefix + locales.ja,
      fr: locales.fr,
    });
    expect(html).not.toMatch(/(?<!\/motion\/_shell)\/assets\//u);
  }
});

it("routes consent, evaluations and feature events under the shell prefix", async () => {
  const gate = randomBytes(32).toString("hex");
  const fixed = "https://apps-test.powerformer.net";
  const app = createGateway({ ...options, visitorConsent: { origin: fixed, gate } });
  const consent = (action: string, cookie = "") =>
    app.request(fixed + mount.shellAssetPrefix + "/__od/visitor-consent", {
      method: "POST",
      headers: {
        cookie,
        origin: fixed,
        "Sec-Fetch-Site": "same-origin",
        "X-OD-Synthetic-Consent": gate,
        "X-OD-Consent-Action": action,
      },
    });
  const accepted = await consent("accept");
  const pairs = accepted.headers.getSetCookie();
  expect(pairs).toHaveLength(2);
  for (const pair of pairs)
    expect(pair).toMatch(/^__Secure-od-motion-(?:consent|vid)=.*; Path=\/motion$/u);
  expect(
    await (await consent("bootstrap", pairs.map((p) => p.split(";")[0]).join("; "))).json(),
  ).toEqual({ state: "active" });
  const flags = await app.request(shell + "/ofrep/v1/evaluate/flags", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ context: { product: "motion" } }),
  });
  expect(flags.status).toBe(200);
  const client = new AbortController();
  const events = await app.request(shell + "/__od/features/v1/events", { signal: client.signal });
  expect(events.headers.get("content-type")).toContain("text/event-stream");
  client.abort();
  await events.body?.cancel();
});

it("checks both sessions on each private request and streams the original method, query and body", async () => {
  const calls: Request[] = [];
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      calls.push(req);
      if (req.url.endsWith("/auth/me")) return Response.json(identity());
      return new Response(await req.text(), {
        headers: [
          ["set-cookie", "omm_session=new; Domain=internal; Path=/api; HttpOnly"],
          ["set-cookie", "omm_oidc_intent=fresh; Secure"],
          ["set-cookie", "om_session=wrong; Path=/"],
        ],
      });
    },
  });
  const path = "/api/projects/a%20b?x=%2F&x=2+3";
  const response = await app.request(svc + path, { method: "PATCH", headers, body: "payload" });
  expect(await response.text()).toBe("payload");
  expect(calls.map((r) => [r.url, r.headers.get("cookie")])).toEqual([
    [mount.gameService + "/auth/me", "om_session=first"],
    [motion + "/auth/me", "omm_session=second; omm_oidc_intent=choice"],
    [motion + path, "omm_session=second; omm_oidc_intent=choice"],
  ]);
  expect(calls[2]?.method).toBe("PATCH");
  expect(response.headers.getSetCookie()).toEqual([
    "omm_session=new; Secure; HttpOnly; SameSite=Lax; Path=/motion",
    "omm_oidc_intent=fresh; Secure; HttpOnly; SameSite=Lax; Path=/motion",
  ]);
  const state = await app.request(shell + "/session", { headers });
  expect(await state.json()).toEqual({ state: "matched" });
  expect(calls).toHaveLength(5);
});

it.each([
  ["account_mismatch", identity("other"), 403],
  ["workspace_mismatch", identity("account", "other"), 403],
  ["motion_signed_out", { authenticated: false }, 401],
  ["unavailable", identity("account", ""), 503],
] as const)("blocks private reads and writes for %s", async (state, value, status) => {
  const send = vi.fn<(request: Request) => Promise<Response>>(async (req: Request) =>
    Response.json(req.url.startsWith(motion) ? value : identity()),
  );
  const app = createGateway({ ...options, fetch: send });
  expect(await (await app.request(shell + "/session", { headers })).json()).toEqual({ state });
  for (const method of ["GET", "POST"])
    expect((await app.request(svc + "/motion-api/projects", { method, headers })).status).toBe(
      status,
    );
  for (const path of mediaPaths)
    expect((await app.request(svc + path, { headers })).status).toBe(status);
  expect(send.mock.calls.every(([req]) => req.url.endsWith("/auth/me"))).toBe(true);
});

it.each([
  [502, 200, 200, 2],
  [500, 503, 503, 2],
  [401, 200, 401, 1],
  [403, 200, 503, 1],
] as const)(
  "checks the mounted identity after HTTP %i then %i",
  async (first, second, status, attempts) => {
    const checks: Request[] = [];
    const writes: Request[] = [];
    const app = createGateway({
      ...options,
      fetch: async (req) => {
        if (req.url === mount.gameService + "/auth/me") return Response.json(identity());
        if (req.url === motion + "/auth/me") {
          checks.push(req);
          return Response.json(identity(), { status: checks.length === 1 ? first : second });
        }
        writes.push(req);
        return Response.json({ ok: true });
      },
    });
    const response = await app.request(svc + "/motion-api/projects", { method: "POST", headers });
    expect(response.status).toBe(status);
    expect(checks).toHaveLength(attempts);
    expect(checks.every((req) => req.signal === checks[0]?.signal)).toBe(true);
    expect(writes).toHaveLength(status === 200 ? 1 : 0);
  },
);

it.each([200, 503])(
  "logs out in order without the identity gate after Game status %s",
  async (status) => {
    const calls: Request[] = [];
    const app = createGateway({
      ...options,
      fetch: async (req) => {
        calls.push(req);
        const game = req.url.startsWith(mount.gameService);
        return Response.json(
          { ok: true },
          {
            status: game ? status : 200,
            headers: [
              [
                "set-cookie",
                (game ? "om" : "omm") + "_session=; Max-Age=0; Domain=example; Path=/",
              ],
              ["set-cookie", "unrelated=; Max-Age=0"],
            ],
          },
        );
      },
    });
    const logout = (source: string) =>
      app.request(shell + "/logout", { method: "POST", headers: { ...headers, origin: source } });
    expect((await logout("https://other.example")).status).toBe(403);
    const response = await logout(origin);
    expect(response.status).toBe(status);
    expect(calls.map((r) => [r.url, r.method, r.headers.get("origin")])).toEqual(
      (status === 200 ? [mount.gameService, motion] : [mount.gameService]).map((base) => [
        base + "/auth/logout",
        "POST",
        origin,
      ]),
    );
    expect(response.headers.getSetCookie()).toEqual(
      status === 200
        ? [
            "om_session=; Max-Age=0; Secure; HttpOnly; SameSite=Lax; Path=/",
            "omm_session=; Max-Age=0; Secure; HttpOnly; SameSite=Lax; Path=/motion",
          ]
        : [],
    );
  },
);

it("rewrites only Motion redirects and preserves Range, HEAD and validators", async () => {
  for (const location of [
    "/auth/silent-complete?q#ok",
    "/api/file",
    "/motion-api/projects",
    "/motion/_svc/auth/me",
    "/motion",
    "https://issuer.example/auth/login",
    "//issuer.example/auth",
  ]) {
    const app = createGateway({
      ...options,
      fetch: async () => new Response(null, { status: 302, headers: { location } }),
    });
    const res = await app.request(svc + "/auth/login");
    expect(res.headers.get("location")).toBe(
      /^\/(auth|api|motion-api)\//u.test(location) ? mount.servicePrefix + location : location,
    );
  }
  const app = createGateway({
    ...options,
    fetch: async (req) =>
      new Response(null, {
        status: 206,
        headers: {
          "content-range": "bytes 0-9/20",
          "x-method": req.method,
          "x-range": req.headers.get("range") ?? "",
          "x-tag": req.headers.get("if-none-match") ?? "",
        },
      }),
  });
  const response = await app.request(svc + "/editor-assets/a.js", {
    method: "HEAD",
    headers: { range: "bytes=0-9", "if-none-match": '"tag"' },
  });
  expect(response.status).toBe(206);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "x-method": "HEAD",
    "x-range": "bytes=0-9",
    "x-tag": '"tag"',
    "content-range": "bytes 0-9/20",
  });
});

async function upstream(listener: RequestListener) {
  const server = createServer((req, res) => {
    if (req.url === "/auth/me") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(identity()));
      return;
    }
    listener(req, res);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const serviceUrl = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const app = createGateway({
    mount: { ...mount, gameService: serviceUrl },
    registry: { products: [{ name: "motion", serviceUrl }] },
    upstreamTimeoutMs: 200,
  });
  return {
    app,
    [Symbol.dispose]() {
      server.closeAllConnections();
      server.close();
    },
  };
}

it("streams 500 MiB with bounded producer lead even past the response deadline", async () => {
  const mib = 1024 * 1024;
  const chunk = new Uint8Array(mib);
  let received = 0;
  let produced = 0;
  let lead = 0;
  using server = await upstream((req, res) => {
    req.on("data", (bytes: Buffer) => {
      received += bytes.length;
    });
    req.on("end", () => res.end(String(received)));
  });
  const stream = new ReadableStream({
    async pull(controller) {
      if (produced < 6 * mib) await delay(50);
      controller.enqueue(chunk);
      produced += chunk.length;
      lead = Math.max(lead, produced - received);
      if (produced === 500 * mib) controller.close();
    },
  });
  const init: RequestInit = { method: "POST", body: stream, duplex: "half" };
  const result = await server.app.request(svc + "/api/projects/import", { ...init, headers });
  expect(await result.text()).toBe(String(500 * mib));
  expect(lead).toBeLessThan(64 * mib);
}, 20000);

it("delivers SSE before completion and propagates disconnect after the header timeout", async () => {
  const closed = Promise.withResolvers<void>();
  using server = await upstream((req, res) => {
    res.setHeader("content-type", "Text/Event-Stream; charset=utf-8");
    res.write("data: first\n\n");
    res.once("close", () => closed.resolve());
    setTimeout(() => res.write("data: next\n\n"), 300);
  });
  const client = new AbortController();
  const result = await server.app.request(svc + "/api/events", { headers, signal: client.signal });
  expect(result.headers.get("x-accel-buffering")).toBe("no");
  const reader = result.body!.getReader();
  for (const chunk of ["first", "next"])
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: " + chunk + "\n\n");
  client.abort();
  await closed.promise;
});

it("gives Game sign-out precedence and rejects ambiguous identities and duplicate credentials", async () => {
  const calls: string[] = [];
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      calls.push(req.url);
      return new Response(null, { status: req.url.startsWith(motion) ? 503 : 401 });
    },
  });
  for (const cookie of ["omm_session=only", cookies]) {
    const result = await app.request(shell + "/session", { headers: { cookie } });
    expect(result.headers.get("vary")).toBe("Cookie");
    expect(await result.json()).toEqual({ state: "game_signed_out" });
  }
  expect(calls).toEqual([mount.gameService + "/auth/me"]);
  expect(
    (
      await app.request(shell + "/session", {
        headers: { cookie: cookies + "; omm_session=duplicate" },
      })
    ).status,
  ).toBe(400);
  const ambiguous = identity();
  ambiguous.workspaces.push({ id: "local", externalWorkspaceId: "duplicate" });
  const invalid = createGateway({ ...options, fetch: async () => Response.json(ambiguous) });
  expect((await invalid.request(shell + "/session", { headers })).status).toBe(503);
});

it("uses only the current application's silent and intent cookies and removes workspace overrides", async () => {
  const game = "om_oidc_intent=g; om_sso_session_" + "a".repeat(32) + "=one";
  const current = "omm_oidc_intent=m; omm_sso_session_" + "b".repeat(16) + "=two";
  const calls: Request[] = [];
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      calls.push(req);
      return Response.json(identity());
    },
  });
  const result = await app.request(svc + "/api/files", {
    headers: {
      cookie: game + "; " + current + "; omm_unknown=no",
      "x-openmotion-workspace-id": "other",
      authorization: "Bearer example",
    },
  });
  expect(result.status).toBe(200);
  expect(calls.map((req) => req.headers.get("cookie"))).toEqual([game, current, current]);
  for (const req of calls) {
    expect(req.headers.has("x-openmotion-workspace-id")).toBe(false);
    expect(req.headers.has("authorization")).toBe(false);
  }
});

it("aligns only to the unique Game workspace, then verifies both identities again", async () => {
  const path = "/motion-api/account/workspaces/switch";
  const switches: unknown[] = [];
  let reads = 0;
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      if (req.url === motion + path) {
        switches.push(await req.json());
        return Response.json({ ok: true });
      }
      reads++;
      const user = identity();
      if (req.url.startsWith(motion) && !switches.length) {
        user.activeWorkspaceId = "another";
        user.workspaces = [
          { id: "another", externalWorkspaceId: "different" },
          { id: "destination", externalWorkspaceId: "workspace" },
        ];
      }
      return Response.json(user);
    },
  });
  const change = (data: object) =>
    app.request(svc + path, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(data),
    });
  expect(await (await app.request(shell + "/session", { headers })).json()).toEqual({
    state: "workspace_mismatch",
    canSwitchWorkspace: true,
  });
  expect(switches).toHaveLength(0);
  expect((await change({ workspaceId: "arbitrary" })).status).toBe(400);
  expect(await (await change({ target: "game" })).json()).toEqual({ ok: true });
  expect(reads).toBe(6);
  expect((await change({ target: "game" })).status).toBe(200);
  expect(switches).toEqual([{ workspaceId: "destination" }]);
});

it.each(["ambiguous", "other account", "missing"])(
  "does not offer or forward a workspace switch for %s membership",
  async (reason) => {
    const peer = identity(reason === "other account" ? "different" : "account", "other");
    if (reason !== "missing") peer.workspaces.push({ id: "one", externalWorkspaceId: "workspace" });
    if (reason === "ambiguous")
      peer.workspaces.push({ id: "two", externalWorkspaceId: "workspace" });
    const send = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
      Response.json(request.url.startsWith(motion) ? peer : identity()),
    );
    const app = createGateway({ ...options, fetch: send });
    const state = reason === "other account" ? "account_mismatch" : "workspace_mismatch";
    expect(await (await app.request(shell + "/session", { headers })).json()).toEqual({ state });
    const result = await app.request(svc + "/motion-api/account/workspaces/switch", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ target: "game" }),
    });
    expect(result.status).toBe(403);
    expect(send.mock.calls.every(([request]) => request.url.endsWith("/auth/me"))).toBe(true);
  },
);

it("requires same-origin writes and permits only the repair logout on a mismatch", async () => {
  const calls: Request[] = [];
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      calls.push(req);
      return Response.json(
        req.url.endsWith("/auth/logout")
          ? { ok: true }
          : identity(req.url.startsWith(motion) ? "other" : "owner"),
      );
    },
  });
  for (const extra of [{}, { origin: "null" }, { origin, "sec-fetch-site": "cross-site" }]) {
    const response = await app.request(svc + "/api/projects", {
      method: "POST",
      headers: { cookie: cookies, ...extra },
    });
    expect(response.status).toBe(403);
  }
  expect(calls).toHaveLength(0);
  const result = await app.request(svc + "/auth/logout", { method: "POST", headers });
  expect(await result.json()).toEqual({ ok: true });
  expect(calls.map((req) => req.url)).toEqual([
    mount.gameService + "/auth/me",
    motion + "/auth/me",
    motion + "/auth/logout",
  ]);
});

it.each([
  ["omm_session=; Max-Age=0; Path=/", "", true],
  ["omm_session=; Max-Age=0; Path=/", "; omm_sso_session_0123456789abcdef=other", false],
  ["omm_session=; Max-Age=600; Path=/", "", false],
  ["omm_session=replaced; Max-Age=0", "", false],
  ["omm_oidc_intent=choice", "", false],
] as const)(
  "only reports confirmed Motion session clearing on repair (%s, %s)",
  async (cookie, extra, cleared) => {
    const app = createGateway({
      ...options,
      fetch: async (req) =>
        req.url.endsWith("/auth/logout")
          ? Response.json({ ok: true }, { headers: { "set-cookie": cookie } })
          : Response.json(identity(req.url.startsWith(motion) ? "other" : "owner")),
    });
    const response = await app.request(svc + "/auth/logout", {
      method: "POST",
      headers: { origin, cookie: cookies + extra },
    });
    expect(await response.json()).toEqual(
      cleared ? { ok: true, state: "motion_signed_out" } : { ok: true },
    );
    expect(response.headers.getSetCookie().every((item) => item.endsWith("Path=/motion"))).toBe(
      true,
    );
  },
);

it("retains Game clear headers and clears local credentials if Motion cannot confirm logout", async () => {
  let attempts = 0;
  const app = createGateway({
    ...options,
    fetch: async (req) => {
      if (req.url.startsWith(motion)) {
        attempts++;
        return new Response(null, { status: 401 });
      }
      return Response.json(
        { ok: true },
        { headers: { "set-cookie": "om_session=; Max-Age=0; Path=/" } },
      );
    },
  });
  const response = await app.request(shell + "/logout", { method: "POST", headers });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ ok: false });
  expect(attempts).toBe(2);
  expect(response.headers.getSetCookie().map((c) => c.split(";")[0])).toEqual([
    "om_session=",
    "omm_session=",
    "omm_oidc_intent=",
  ]);
});

it("isolates external OAuth and MCP from cookies, while browser authorization requires a match", async () => {
  const app = createGateway({
    ...options,
    fetch: async (req) =>
      Response.json({ cookie: req.headers.get("cookie"), auth: req.headers.get("authorization") }),
  });
  const auth = "Bearer example";
  for (const path of ["/mcp", "/oauth/token", "/oauth/register", "/oauth/revoke"]) {
    const res = await app.request(svc + path, {
      method: "POST",
      headers: { cookie: cookies, authorization: auth },
    });
    expect(await res.json()).toEqual({ cookie: null, auth });
  }
  const path = "/oauth/authorize?client_id=example&state=opaque";
  const redirect = await app.request(svc + path);
  expect(redirect.status).toBe(302);
  const target = new URL(redirect.headers.get("location") ?? "", origin);
  expect(target.pathname).toBe("/motion");
  expect(target.searchParams.get("authorizeReturnTo")).toBe(mount.servicePrefix + path);
  const denied = await app.request(svc + path, {
    method: "POST",
    headers: { origin, authorization: auth },
  });
  expect(denied.status).toBe(401);
  expect(await denied.json()).toEqual({ state: "game_signed_out" });
});

it("accepts a single local login return and keeps callback transactions scoped", async () => {
  const app = createGateway({
    ...options,
    fetch: async (req) =>
      new Response(new URL(req.url).searchParams.get("returnTo"), {
        headers: { "set-cookie": "omm_oidc_silent_abcdef1234567890=tx; Path=/auth; Domain=bad" },
      }),
  });
  for (const [query, expected] of [
    ["returnTo=/motion/editor/item", "/motion/editor/item"],
    ["returnTo=/motion/_svc/auth/silent-complete", "/motion/_svc/auth/silent-complete"],
    ["returnTo=/motion/_svc/api/projects", "/motion"],
    ["returnTo=//elsewhere.example", "/motion"],
    ["returnTo=/motion/a&returnTo=/motion/b", "/motion"],
    ["returnTo=/motion/%252e%252e/api", "/motion"],
  ]) {
    const response = await app.request(svc + "/auth/login?" + query);
    expect(await response.text()).toBe(expected);
    expect(response.headers.getSetCookie()).toEqual([
      "omm_oidc_silent_abcdef1234567890=tx; Secure; HttpOnly; SameSite=Lax; Path=/motion",
    ]);
  }
});

it("rejects ambiguous service paths before any session lookup or service dispatch", async () => {
  const send = vi.fn<(req: Request) => Promise<Response>>(async () => Response.json(identity()));
  const app = createGateway({ ...options, fetch: send });
  for (const [method, path] of [
    ["POST", "//motion-api/account/workspaces/switch"],
    ["POST", "/motion-api/account/workspaces/switch/"],
    ["POST", "/motion-api/account/workspaces/%73witch"],
    ["POST", "/motion-api/Account/workspaces/switch"],
    ["POST", "/auth//logout"],
    ["POST", "/auth/logout/"],
    ["POST", "/auth/%6cogout"],
    ["POST", "/AUTH/LOGOUT"],
    ["GET", "//auth/login"],
    ["GET", "/auth/login/"],
    ["GET", "/auth/%6Cogin"],
    ["GET", "/auth/Login"],
    ["GET", "/auth/Callback"],
    ["GET", "/auth/%73ilent-complete"],
    ["GET", "/oauth/authorize/"],
    ["GET", "/web/..%2fapi/projects"],
    ["GET", "/mcp-ui/a%2F..%2Fprivate"],
    ["GET", "/web/file%5Cname"],
    ["GET", "/web/%2eindex"],
    ["GET", "/api/%00"],
    ["GET", "/api/%0a"],
    ["GET", "/api/%0D"],
    ["GET", "/api/%zz"],
    ["GET", "/auth/%256cogout"],
  ] as const) {
    const response = await app.request(svc + path, { method, headers });
    expect(response.status).toBe(400);
  }
  expect(send).not.toHaveBeenCalled();
});

it("checks raw service paths before URL normalization and observes session responses", async () => {
  const app = createGateway(options);
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((req, res) => {
    observeRequest(req, res, { env: "test" }, undefined);
    return handle(req, res);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const read = (path: string) =>
      new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
        get({ hostname: "127.0.0.1", port, path, headers: { host: "lane.example" } }, (res) => {
          res.resume();
          resolve(res);
        }).on("error", reject);
      });
    const raw = await read("/motion/_svc/web/%2e%2e/api/projects");
    expect(raw.statusCode).toBe(404);
    const probe = await read("/motion/_shell/session");
    expect(probe.statusCode).toBe(200);
    expect(probe.headers["x-od-request-id"]).toBeTruthy();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it("drains before session lookups, repair, logout and business requests", async () => {
  const send = vi.fn<(req: Request) => Promise<Response>>(async () => Response.json(identity()));
  const app = createGateway({ ...options, fetch: send, isDraining: () => true });
  for (const [method, url] of [
    ["GET", shell + "/session"],
    ["POST", shell + "/logout"],
    ["POST", svc + "/auth/logout"],
    ["POST", svc + "/motion-api/account/workspaces/switch"],
    ["GET", svc + "/api/projects"],
    ["GET", svc + "/oauth/authorize"],
  ] as const) {
    const res = await app.request(url, { method, headers });
    expect(res.status).toBe(503);
    expect(res.headers.get("connection")).toBe("close");
    expect(await res.json()).toEqual({ error: "gateway_draining" });
  }
  expect(send).not.toHaveBeenCalled();
});

it("applies the configured transport and privacy headers to local lane responses", async () => {
  const app = createGateway({
    ...options,
    responseHeaderHosts: new Set(["lane.example"]),
    fetch: async () => Response.json({ ok: true }),
  });
  for (const [method, url, status] of [
    ["GET", shell + "/session", 200],
    ["POST", shell + "/logout", 200],
    ["GET", svc + "/api/projects", 401],
    ["GET", svc + "/oauth/authorize", 302],
    ["POST", svc + "/auth/logout", 401],
    ["POST", svc + "/motion-api/account/workspaces/switch", 400],
  ] as const) {
    const res = await app.request(url, { method, headers: { origin } });
    expect(res.status).toBe(status);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "strict-transport-security": "max-age=300",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "private, no-store",
    });
  }
});

it("pins every silent login to exactly one completion URL", async () => {
  const app = createGateway({
    ...options,
    fetch: async (req) => Response.json(new URL(req.url).searchParams.getAll("returnTo")),
  });
  for (const query of [
    "prompt=none",
    "prompt=none&returnTo=/motion/editor/1",
    "prompt=none&returnTo=/motion/_svc/oauth/authorize",
    "prompt=login&prompt=none&returnTo=/motion&returnTo=/motion/editor",
    "prompt=none&returnTo=/motion/_svc/auth/silent-complete",
  ]) {
    const res = await app.request(svc + "/auth/login?" + query);
    expect(await res.json()).toEqual(["/motion/_svc/auth/silent-complete"]);
  }
});

it("forwards only public runtime, catalog and health reads without a session or credentials", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async (request: Request) =>
      new Response(null, {
        status: request.url.endsWith("/motion-api/health") ? 503 : 200,
        headers: { "set-cookie": "omm_session=unexpected; Path=/; Secure" },
      }),
  );
  const app = createGateway({ ...options, fetch: send });
  for (const path of [
    "/api/motion/runtime-config",
    ...mediaPaths,
    "/motion-api/template-catalog?covered=true&limit=6",
    "/api/template-catalog",
    "/api/health",
    "/motion-api/health",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      for (const credentials of [
        undefined,
        {
          origin,
          cookie: mediaPaths.includes(path) ? "omm_session=orphan" : cookies,
          authorization: "Bearer ignored",
          "x-workspace-id": "other",
        },
      ]) {
        const response = await app.request(svc + path, {
          method,
          ...(credentials && { headers: credentials }),
        });
        expect(response.status).toBe(path === "/motion-api/health" ? 503 : 200);
        expect(response.headers.has("set-cookie")).toBe(false);
        const forwarded = send.mock.lastCall?.[0];
        expect(forwarded?.url).toBe(motion + path);
        expect(forwarded?.method).toBe(method);
        for (const name of ["cookie", "authorization", "x-workspace-id"])
          expect(forwarded?.headers.has(name)).toBe(false);
      }
    }
  }
  expect(send).toHaveBeenCalledTimes(28);
});

const mediaOrigin = "https://media.example";

it.each(mediaPaths)("retains pre-guest paired session behavior on %s", async (path) => {
  for (const method of ["GET", "HEAD"]) {
    const calls: Request[] = [];
    const target = "https://legacy.example/file?opaque=a%2Fb+z";
    const app = createGateway({
      ...options,
      fetch: async (req) => {
        calls.push(req);
        if (req.url.endsWith("/auth/me")) return Response.json(identity());
        return new Response(null, {
          status: 302,
          headers: { location: target, "set-cookie": "omm_session=new; Path=/" },
        });
      },
    });
    const response = await app.request(svc + path, {
      method,
      headers: {
        ...headers,
        authorization: "Bearer ignored",
        "x-workspace-id": "other",
        range: "bytes=1-8",
      },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location") === target).toBe(true);
    expect(response.headers.getSetCookie()).toEqual([
      "omm_session=new; Secure; HttpOnly; SameSite=Lax; Path=/motion",
    ]);
    expect(calls.map((req) => [req.url, req.headers.get("cookie")])).toEqual([
      [mount.gameService + "/auth/me", "om_session=first"],
      [motion + "/auth/me", "omm_session=second; omm_oidc_intent=choice"],
      [motion + path, "omm_session=second; omm_oidc_intent=choice"],
    ]);
    expect(calls[2]?.method).toBe(method);
    expect(calls[2]?.headers.get("range")).toBe("bytes=1-8");
    expect(calls[2]?.headers.has("authorization")).toBe(false);
    expect(calls[2]?.headers.has("x-workspace-id")).toBe(false);
  }
});

it.each(mediaPaths)("forwards only approved guest media redirects on %s", async (path) => {
  for (const method of ["GET", "HEAD"]) {
    const target = mediaOrigin + "/file?opaque=a%2Fb+z&v=1";
    const send = vi.fn<(req: Request) => Promise<Response>>(async (req) => {
      if (req.url.endsWith("/auth/me")) return Response.json({}, { status: 401 });
      return new Response(null, {
        status: 302,
        headers: { location: target, "set-cookie": "omm_session=unexpected" },
      });
    });
    const app = createGateway({
      ...options,
      mount: { ...mount, motionMediaOrigins: [mediaOrigin] },
      fetch: send,
    });
    for (const cookie of ["", cookies]) {
      const response = await app.request(svc + path, {
        method,
        headers: { origin, cookie, authorization: "Bearer ignored", "x-workspace-id": "other" },
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("location") === target).toBe(true);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const forwarded = send.mock.lastCall?.[0];
      expect(forwarded?.url).toBe(motion + path);
      for (const name of ["cookie", "authorization", "x-workspace-id"])
        expect(forwarded?.headers.has(name)).toBe(false);
    }
    expect(send).toHaveBeenCalledTimes(3);
  }
});

it("isolates Test media from production and fails closed without a valid production origin", () => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "1");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", "127.0.0.1/32");
  for (const setting of [
    undefined,
    "",
    "http://media.example",
    "https://*.example",
    mediaOrigin + "/path",
    mediaOrigin + ",invalid",
    mediaOrigin + ",https://-cdn.example",
    mediaOrigin + ",https://cdn-.example",
    mediaOrigin + ",https://" + "a".repeat(64) + ".example",
    mediaOrigin + ",https://" + ("a".repeat(63) + ".").repeat(3) + "b".repeat(62),
    overlay.motionStorage,
  ]) {
    vi.stubEnv("OD_MOTION_MEDIA_ORIGINS", setting);
    expect(siteMount(readProductionSite()!).motionMediaOrigins ?? []).toEqual([]);
  }
  const cdn = "https://" + "a".repeat(63) + ".cdn-edge.example:8443";
  vi.stubEnv("OD_MOTION_MEDIA_ORIGINS", mediaOrigin + "," + cdn);
  const site = readProductionSite()!;
  expect(siteMount(site).motionMediaOrigins).toEqual([mediaOrigin, cdn]);
  expect(siteMount({ ...site, test: true }).motionMediaOrigins).toEqual([overlay.motionStorage]);
});

it("rejects guest redirects with missing configuration or an unapproved authority", async () => {
  for (const location of [
    "https://media.example.evil.example/object",
    "https://evil.example@media.example/object",
    "https://media.example@evil.example/object",
    "https://media.example:444/object",
    "https://media.example./object",
    "https://media.example/object, https://evil.example/",
    "http://media.example/object",
    "//media.example/object",
    "/object",
    "https://media.example\\@evil.example/",
    "https:media.example/object",
    "invalid",
  ]) {
    const app = createGateway({
      ...options,
      mount: { ...mount, motionMediaOrigins: [mediaOrigin] },
      fetch: async () => new Response(null, { status: 302, headers: { location } }),
    });
    const response = await app.request(svc + mediaPaths[0]);
    expect(response.status).toBe(502);
    expect(response.headers.has("location")).toBe(false);
  }
  const app = createGateway({ ...options, fetch: async () => Response.redirect(mediaOrigin) });
  expect((await app.request(svc + mediaPaths[0])).status).toBe(502);
});

it.each([
  "/api/motion/runtime-config",
  "/api/templates/demo/poster",
  "/api/templates/demo/preview",
])("rejects redirects and Location headers on public reads of %s", async (path) => {
  for (const method of ["GET", "HEAD"]) {
    for (const [status, location] of [
      [302, "https://storage.example/object"],
      [302, undefined],
      [307, mediaOrigin + "/object"],
      [200, mediaOrigin + "/object"],
      [307, "/api/templates/other/poster"],
      [300, undefined],
      [304, undefined],
      [399, undefined],
      [200, "https://storage.example/object"],
      [200, ""],
    ] as const) {
      const send = vi.fn<() => Promise<Response>>(async () => {
        const responseHeaders = new Headers({ "set-cookie": "omm_session=unexpected" });
        if (location !== undefined) responseHeaders.set("location", location);
        return new Response(status === 304 ? null : "private upstream response", {
          status,
          headers: responseHeaders,
        });
      });
      const app = createGateway({
        ...options,
        mount: { ...mount, motionMediaOrigins: [mediaOrigin] },
        fetch: send,
      });
      const response = await app.request(svc + path, { method });
      expect(send).toHaveBeenCalledOnce();
      expect(response.status).toBe(502);
      expect(response.headers.has("location")).toBe(false);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.text()).not.toContain("private upstream response");
    }
  }
});

it("never redirects public runtime configuration to a media origin", async () => {
  const app = createGateway({
    ...options,
    mount: { ...mount, motionMediaOrigins: [mediaOrigin] },
    fetch: async () => Response.redirect(mediaOrigin),
  });
  expect((await app.request(svc + "/api/motion/runtime-config")).status).toBe(502);
});

it("keeps catalog writes, private reads and lookalike paths behind the session check", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => new Response());
  const app = createGateway({ ...options, fetch: send });
  for (const [method, path] of [
    ["POST", "/api/templates/demo/poster"],
    ["PATCH", "/api/templates/demo/preview"],
    ["GET", "/api/Motion/runtime-config"],
    ["GET", "/api/motion/Runtime-Config"],
    ["GET", "/api/Templates/demo/poster"],
    ["GET", "/api/templates/demo/Poster"],
    ["HEAD", "/api/templates/demo/PREVIEW"],
    ["GET", "/api/templates/demo/poster/"],
    ["GET", "/api/templates/demo/source/preview"],
    ["GET", "/api/templates/demo/preview/extra"],
    ["GET", "/api/templates/%64emo/preview"],
    ["GET", "/api/templates/" + "x".repeat(129) + "/poster"],
    ["GET", "/api/templates/demo"],
    ["GET", "/api/projects/demo/preview"],
    ["GET", "/motion-api/templates/demo/preview"],
    ["POST", "/motion-api/phase1/call"],
    ["POST", "/api/motion/runtime-config"],
    ["PUT", "/api/motion/runtime-config"],
    ["DELETE", "/api/motion/runtime-config"],
    ["GET", "/api/motion/runtime-config/"],
    ["GET", "/api/motion/runtime-config/private"],
    ["GET", "/api/motion/%72untime-config"],
    ["GET", "/motion-api/project/status?view=summary"],
    ["GET", "/motion-api/assets"],
    ["GET", "/motion-api/account/summary"],
    ["POST", "/motion-api/template-catalog"],
    ["PUT", "/api/health"],
    ["DELETE", "/api/template-catalog"],
    ["PATCH", "/motion-api/health"],
    ["POST", "/motion-api/templates/demo/clone"],
    ["POST", "/api/templates/demo/open"],
    ["GET", "/motion-api/projects"],
    ["GET", "/motion-api/template-catalog/private"],
    ["GET", "/api/healthcheck"],
    ["GET", "/api/%68ealth"],
  ] as const) {
    expect((await app.request(svc + path, { method, headers: { origin } })).status).toBe(401);
  }
  expect(send).not.toHaveBeenCalled();
});

it("strips credentials from public reads and protocol preflights only on their exact routes", async () => {
  const app = createGateway({
    ...options,
    fetch: async (req) =>
      Response.json({
        method: req.method,
        cookie: req.headers.get("cookie"),
        auth: req.headers.get("authorization"),
      }),
  });
  const authHeaders = {
    origin: "https://client.example",
    cookie: cookies,
    authorization: "Bearer example",
  };
  for (const [method, url] of [
    ["GET", svc + "/web/index.html"],
    ["HEAD", svc + "/editor-assets/app.js"],
    ["GET", svc + "/connect/integration"],
    ["GET", svc + "/install.md"],
    ["OPTIONS", svc + "/mcp"],
    ["OPTIONS", svc + "/oauth/token"],
    ["OPTIONS", svc + "/oauth/register"],
    ["OPTIONS", svc + "/oauth/revoke"],
    ["OPTIONS", origin + "/.well-known/oauth-authorization-server/motion/_svc"],
    ["OPTIONS", origin + "/.well-known/oauth-protected-resource/motion/_svc/mcp"],
  ] as const) {
    const res = await app.request(url, { method, headers: authHeaders });
    expect(res.status).toBe(200);
    if (method === "HEAD") continue;
    expect(await res.json()).toEqual({ method, cookie: null, auth: null });
  }
  const denied = await app.request(svc + "/oauth/authorize", {
    method: "OPTIONS",
    headers: authHeaders,
  });
  expect(denied.status).toBe(403);
});

it("normalizes logout cookie whitespace and handles expiration-only clearing with Max-Age precedence", async () => {
  const expires = "Thu, 01 Jan 1970 00:00:00 GMT";
  const app = createGateway({
    ...options,
    fetch: async (req) =>
      Response.json(
        { ok: true },
        {
          headers: req.url.startsWith(motion)
            ? []
            : [
                ["set-cookie", "om_onetap_ctx=; Path=/auth ; Max-Age = 0 ; Secure"],
                ["set-cookie", "om_session=; Expires=" + expires + "; Path=/"],
                ["set-cookie", "om_oidc_tx=; Max-Age=60; Expires=" + expires],
              ],
        },
      ),
  });
  const res = await app.request(shell + "/logout", { method: "POST", headers });
  expect(res.headers.getSetCookie()).toEqual([
    "om_onetap_ctx=; Max-Age=0; Secure; HttpOnly; SameSite=Lax; Path=/auth",
    "om_session=; Expires=" + expires + "; Secure; HttpOnly; SameSite=Lax; Path=/",
  ]);
});

it("aborts a stalled request stream without waiting for upload completion", async () => {
  const closed = Promise.withResolvers<void>();
  using server = await upstream((req, res) => {
    req.resume();
    res.once("close", () => closed.resolve());
  });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16));
    },
  });
  const result = await server.app.request(svc + "/api/projects/import", {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  });
  expect(result.status).toBe(504);
  expect(await result.json()).toMatchObject({ error: "upstream_timeout" });
  await closed.promise;
});
