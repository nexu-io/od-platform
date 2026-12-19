import {
  setupTestSite,
  host,
  rehearsalOptions,
  bothMounts,
  documentHeaders,
  verified,
} from "../../../scripts/lib/test-site-fixture.ts";
import { accountRollout } from "./account-rollout.ts";
import { expect, it, vi } from "vitest";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { readProductionSite } from "./env.ts";
import * as pointers from "./pointers/refresh.ts";
import { type GatewayOptions } from "./app.ts";

setupTestSite();
async function rolloutFixture(root: string) {
  vi.stubEnv("OD_ACCOUNT_ROLLOUT", "1");
  const fixture = await rehearsalOptions(root);
  for (const product of [fixture.motion, fixture.game]) {
    product.current.candidate = product.next;
    product.current.rolloutId = "test-account-rollout";
    product.current.weight = 25;
    product.current.approval = "fixture";
  }
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(verified));
  return { ...fixture, send, gatewayOptions: { ...fixture.input, fetch: send } };
}

it("rejects malformed account routing settings", () => {
  vi.stubEnv("OD_ACCOUNT_ROLLOUT", "yes");
  expect(readProductionSite).toThrow("OD_ACCOUNT_ROLLOUT");
});

it.each([
  { app: "motion", path: "/motion", service: overlay.motion, session: "omm_session=motion" },
  { app: "game", path: "/studios/game", service: overlay.service, session: "om_session=game" },
] as const)(
  "resolves only the mounted $app session across replicas and generations",
  async ({ app, path, service, session }) => {
    using dir = tempDirectory("account-rollout-");
    const fixture = await rolloutFixture(dir.path);
    const { current, previous, next } = fixture[app];
    const { send } = fixture;
    send.mockImplementation(async (request) =>
      Response.json(
        request.headers.get("cookie") === session
          ? verified
          : { ...verified, user: { appUserId: "synthetic-1" } },
      ),
    );
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    try {
      using readers = vi.spyOn(pointers, "refreshingPointer");
      using a = await productionFixture(bothMounts, fixture.gatewayOptions);
      using b = await productionFixture(bothMounts, fixture.gatewayOptions);
      for (const [weight, kill, candidate] of [
        [0, false, false],
        [5, false, false],
        [25, false, true],
        [50, false, true],
        [25, false, true],
        [25, true, false],
        [100, true, false],
        [100, false, true],
        [0, false, false],
      ] as const) {
        Object.assign(current, { weight, kill, generation: current.generation + 1 });
        await vi.advanceTimersByTimeAsync(2100);
        await Promise.all(readers.mock.results.map(({ value }) => value.pendingReplacement()));
        send.mockClear();
        const lookup = weight > 0 && weight < 100 && !kill;
        for (const replica of [a, b]) {
          const result = await replica.read(path, documentHeaders);
          expect(result.status).toBe(200);
          expect(result.headers["x-od-release"]).toBe(fixture.image);
          expect(result.headers["cache-control"]).toContain("no-store");
          expect(result.headers["set-cookie"]).toBeUndefined();
          expect(result.body).toContain('"generation":' + current.generation);
          expect(result.body).toContain('"version":"' + (candidate ? next : previous) + '"');
          expect(result.body).not.toContain("synthetic-");
          const excluded = await replica.read(path, {
            ...documentHeaders,
            cookie: session + "-other",
          });
          const other = weight === 100 && !kill ? next : previous;
          expect(excluded.body).toContain('"version":"' + other + '"');
          expect(excluded.body).toContain('"generation":' + current.generation);
          const anonymous = await replica.read(path, { "sec-fetch-dest": "document" });
          expect(anonymous.body).toContain(weight === 100 && !kill ? next : previous);
        }
        expect(send).toHaveBeenCalledTimes(lookup ? 4 : 0);
        for (const [index, [request]] of send.mock.calls.entries()) {
          expect(request.url).toBe(service + "/auth/me");
          expect(request.method).toBe("GET");
          expect(request.redirect).toBe("manual");
          expect(request.headers.get("host")).toBe(host);
          expect(request.headers.get("cookie")).toBe(index % 2 ? session + "-other" : session);
          expect(request.headers.has("x-account-id")).toBe(false);
          expect(request.headers.has("authorization")).toBe(false);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it("rechecks the account on each navigation through switch, logout and invalid identities", async () => {
  using dir = tempDirectory("account-switch-");
  const { gatewayOptions, motion, send } = await rolloutFixture(dir.path);
  using server = await productionFixture(bothMounts, gatewayOptions);
  const page = async () => (await server.read("/motion", documentHeaders)).body;
  expect(await page()).toContain(motion.next);
  for (const change of [
    { user: { appUserId: "synthetic-1" } },
    { authenticated: false },
    { authMode: "local" },
    { authMethod: "token" },
    { user: { id: "synthetic-5" } },
    { user: { appUserId: " synthetic-5" } },
    { user: { appUserId: "" } },
    { workspaces: [] },
  ]) {
    send.mockResolvedValueOnce(Response.json({ ...verified, ...change }));
    expect(await page()).toContain(motion.previous);
  }
  for (const status of [302, 401, 503]) {
    send.mockResolvedValueOnce(new Response(null, { status }));
    expect(await page()).toContain(motion.previous);
  }
  expect(await page()).toContain(motion.next);
  expect(send).toHaveBeenCalledTimes(13);
});

it.each([
  { dnt: "1" },
  { "sec-gpc": "1" },
  { dnt: "0, 1" },
  { "sec-gpc": "1, 0" },
  { cookie: "om_session=game" },
  { cookie: "omm_oidc_intent=only" },
  { cookie: "omm_session=" },
  { cookie: "omm_session=one; omm_session=two" },
  { cookie: "omm_session=one; omm_sso_session_0123456789abcdef=two" },
  { cookie: "omm_session=one; omm_oidc_tx=switching" },
  { "sec-fetch-dest": "empty" },
])("keeps ineligible requests stable before any account lookup %j", async (headers) => {
  using dir = tempDirectory("account-skip-");
  const { gatewayOptions, motion, send } = await rolloutFixture(dir.path);
  using server = await productionFixture(bothMounts, gatewayOptions);
  expect((await server.read("/motion", { ...documentHeaders, ...headers })).body).toContain(
    motion.previous,
  );
  expect(send).not.toHaveBeenCalled();
});

it("bounds a stalled account lookup and ignores its late result", async () => {
  using dir = tempDirectory("account-deadline-");
  const { gatewayOptions, game, send } = await rolloutFixture(dir.path);
  const late = Promise.withResolvers<Response>();
  send.mockReturnValueOnce(late.promise);
  using server = await productionFixture(bothMounts, gatewayOptions);
  const page = await server.read("/studios/game", documentHeaders);
  expect(page.body).toContain(game.previous);
  expect(send.mock.calls[0]?.[0].signal.aborted).toBe(true);
  late.resolve(Response.json(verified));
  expect((await server.read("/studios/game", documentHeaders)).body).toContain(game.next);
});

it("leaves ordinary Test admission intact by default and ignores account routing with rules", async () => {
  using dir = tempDirectory("account-off-");
  const { gatewayOptions, game, send } = await rolloutFixture(dir.path);
  for (const flag of [undefined, "0", "1"]) {
    vi.stubEnv("OD_ACCOUNT_ROLLOUT", flag);
    if (flag === "1") game.current.rules = [{ kind: "internal" }];
    using server = await productionFixture(bothMounts, gatewayOptions);
    const result = await server.read("/studios/game", documentHeaders);
    expect(result.body).toContain(game.previous);
  }
  expect(send).not.toHaveBeenCalled();
});

it("limits pending account checks per mount and recovers when the requests finish", async () => {
  const gate = Promise.withResolvers<void>();
  const send = vi.fn<NonNullable<GatewayOptions["fetch"]>>(async () => {
    await gate.promise;
    return Response.json(verified);
  });
  const check = accountRollout(send, overlay.motion, host, true);
  const request = new Request(overlay.origin + "/motion", { headers: documentHeaders });
  const pending = Array.from({ length: 32 }, () => check(request));
  expect(await check(request)).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(32);
  gate.resolve();
  await Promise.all(pending);
  expect(await check(request)).toEqual({ routingAccount: verified.user.appUserId });
});
