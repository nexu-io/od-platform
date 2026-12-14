import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DESIGN_MACHINE_ALLOWLIST_PATH,
  DESIGN_MACHINE_ORIGIN,
  designMachineRoute,
} from "../../../registry/design-test-machine.ts";
import { STATISTICS_CONSENT_PATH } from "../../../registry/statistics-consent.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { designMachineVerifier, type MachineDenyReason } from "./design-test-machine.ts";
import { readDesignMachineSetting } from "./env.ts";
import { accessVerifier } from "./preview/access.ts";

const issuer = "https://fixture.cloudflareaccess.com";
const audience = "1".repeat(64);
const client = "synthetic-machine.access";
const tick = Date.parse("2026-01-01T00:00:00Z");
const claims = {
  iss: issuer,
  aud: [audience],
  type: "app",
  sub: "",
  common_name: client,
  iat: tick / 1000 - 1,
  exp: tick / 1000 + 60,
};
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jsonKey = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "fixture",
  alg: "RS256",
  use: "sig",
};
const config = () =>
  JSON.stringify({
    schema: 1,
    clientIdSha256: createHash("sha256").update(client).digest("hex"),
    expiresAt: new Date(tick + 600_000).toISOString(),
  });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function request(
  patch: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  signingKey = keys.privateKey,
) {
  const parts = `${encode({ alg: "RS256", kid: "fixture", ...header })}.${encode({ ...claims, ...patch })}`;
  const jwt = `${parts}.${sign("RSA-SHA256", Buffer.from(parts), signingKey).toString("base64url")}`;
  return new Request(DESIGN_MACHINE_ORIGIN + "/design", {
    headers: { "cf-access-jwt-assertion": jwt },
  });
}
function fixture(
  read = async () => config(),
  now = () => tick,
  fetcher: typeof fetch = async () => Response.json({ keys: [jsonKey] }),
) {
  return designMachineVerifier(issuer, audience, DESIGN_MACHINE_ALLOWLIST_PATH, fetcher, now, read);
}

describe("fixed Test machine identity", () => {
  it("is opt-in only with the exact projected file and Test Design configuration", () => {
    expect(readDesignMachineSetting("prod", false, "")).toBeUndefined();
    expect(readDesignMachineSetting("test", true, DESIGN_MACHINE_ALLOWLIST_PATH)).toBe(
      DESIGN_MACHINE_ALLOWLIST_PATH,
    );
    for (const [env, enabled, path] of [
      ["prod", true, DESIGN_MACHINE_ALLOWLIST_PATH],
      ["staging", true, DESIGN_MACHINE_ALLOWLIST_PATH],
      ["test", false, DESIGN_MACHINE_ALLOWLIST_PATH],
      ["test", true, "/tmp/other"],
    ] as const) {
      expect(() => readDesignMachineSetting(env, enabled, path)).toThrow("Invalid fixed Test");
    }
  });
  it("verifies the actual signature and exact signed service identity while leaving other identities untouched", async () => {
    const verify = fixture();
    expect(await verify(request())).toBe("admitted");
    expect(await verify(request({ common_name: "unconfigured-machine.access" }))).toBe("unmatched");
    expect(
      await verify(
        request({ common_name: undefined, sub: "human", email: "person@example.invalid" }),
      ),
    ).toBe("unmatched");
    expect(await verify(new Request(DESIGN_MACHINE_ORIGIN + "/design"))).toBe("unmatched");
    const another = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(await verify(request({}, {}, another.privateKey))).toBe("denied");
    for (const patch of [
      { iss: "https://wrong.cloudflareaccess.com" },
      { aud: ["2".repeat(64)] },
      { aud: [audience, audience] },
      { type: "org" },
      { sub: "human" },
      { email: "user@example.invalid" },
      { exp: tick / 1000 },
      { iat: tick / 1000 + 1 },
      { nbf: tick / 1000 + 1 },
    ]) {
      expect(await verify(request(patch))).toBe("denied");
    }
    expect(await verify(request({}, { alg: "HS256" }))).toBe("denied");
    expect(await verify(request({}, { kid: "unknown" }))).toBe("denied");
  });
  it("accepts only the two exact single-audience representations, with signature and identity checks", async () => {
    const verify = fixture();
    const report = vi.fn<(reason: MachineDenyReason) => void>();
    for (const aud of [audience, [audience]]) {
      expect(await verify(request({ aud }), report)).toBe("admitted");
    }
    expect(report).not.toHaveBeenCalled();
    const another = generateKeyPairSync("rsa", { modulusLength: 2048 });
    for (const aud of [audience, [audience]]) {
      expect(await verify(request({ aud }, {}, another.privateKey))).toBe("denied");
      expect(await verify(request({ aud, iss: "https://wrong.cloudflareaccess.com" }))).toBe(
        "denied",
      );
      expect(await verify(request({ aud, sub: "synthetic-human" }))).toBe("denied");
      expect(await verify(request({ aud, exp: tick / 1000 }))).toBe("denied");
      expect(await verify(request({ aud, common_name: "unconfigured-machine.access" }))).toBe(
        "unmatched",
      );
    }
  });
  it("classifies invalid audiences without accepting extras, coercing shapes or exposing claim values", async () => {
    const verify = fixture();
    const report = vi.fn<(reason: MachineDenyReason) => void>();
    for (const [aud, reason] of [
      ["other-audience", "jwt_audience_scalar_mismatch"],
      ["", "jwt_audience_scalar_mismatch"],
      [audience + " ", "jwt_audience_scalar_mismatch"],
      [["other-audience"], "jwt_audience_array_mismatch"],
      [[""], "jwt_audience_array_mismatch"],
      [[audience + " "], "jwt_audience_array_mismatch"],
      [[audience, "other-audience"], "jwt_audience_array_multiple"],
      [["other-audience", audience], "jwt_audience_array_multiple"],
      [[audience, audience], "jwt_audience_array_multiple"],
      [[audience, null], "jwt_audience_array_multiple"],
      [[], "jwt_audience_shape"],
      [[null], "jwt_audience_shape"],
      [[0], "jwt_audience_shape"],
      [[[audience]], "jwt_audience_shape"],
      [null, "jwt_audience_shape"],
      [undefined, "jwt_audience_shape"],
      [false, "jwt_audience_shape"],
      [0, "jwt_audience_shape"],
      [{ aud: audience }, "jwt_audience_shape"],
    ] as const) {
      report.mockClear();
      expect(await verify(request({ aud }), report)).toBe("denied");
      expect(report).toHaveBeenCalledExactlyOnceWith(reason);
    }
  });
  it("reports only fixed denial enums for the configured machine identity", async () => {
    const verify = fixture();
    const report = vi.fn<(reason: MachineDenyReason) => void>();
    expect(await verify(request(), report)).toBe("admitted");
    expect(await verify(request({ common_name: "unconfigured-machine.access" }), report)).toBe(
      "unmatched",
    );
    expect(report).not.toHaveBeenCalled();
    const another = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const invalidHeader = request();
    const assertion = invalidHeader.headers.get("cf-access-jwt-assertion")!;
    invalidHeader.headers.set(
      "cf-access-jwt-assertion",
      encode("not-an-object") + assertion.slice(assertion.indexOf(".")),
    );
    for (const [input, reason] of [
      [invalidHeader, "jwt_header"],
      [request({}, { alg: "HS256" }), "jwt_algorithm"],
      [request({}, { kid: undefined }), "jwt_kid"],
      [request({ iss: "https://wrong.cloudflareaccess.com" }), "jwt_issuer"],
      [request({ type: "org" }), "jwt_type"],
      [request({ aud: [audience, audience] }), "jwt_audience_array_multiple"],
      [request({ sub: "synthetic-human" }), "jwt_subject"],
      [request({ email: "synthetic@example.invalid" }), "jwt_email_present"],
      [request({ exp: undefined }), "jwt_expiry_invalid"],
      [request({ exp: tick / 1000 }), "jwt_expired"],
      [request({ iat: undefined }), "jwt_issued_at_invalid"],
      [request({ iat: tick / 1000 + 1 }), "jwt_issued_at_future"],
      [request({ nbf: "invalid" }), "jwt_not_before_invalid"],
      [request({ nbf: tick / 1000 + 1 }), "jwt_not_before_future"],
      [request({}, { kid: "unknown" }), "jwks_key_unavailable"],
      [request({}, {}, another.privateKey), "jwt_signature"],
    ] as const) {
      report.mockClear();
      expect(await verify(input, report)).toBe("denied");
      expect(report).toHaveBeenCalledExactlyOnceWith(reason);
    }
    report.mockClear();
    const unavailable = fixture(
      async () => config(),
      () => tick,
      async () => new Response("", { status: 503 }),
    );
    expect(await unavailable(request(), report)).toBe("denied");
    expect(report).toHaveBeenCalledExactlyOnceWith("jwks_unavailable");
  });
  it("reports allowlist denial stages without reporting an unknown identity", async () => {
    let value = config();
    const verify = fixture(async () => value);
    const report = vi.fn<(reason: MachineDenyReason) => void>();
    expect(await verify(request(), report)).toBe("admitted");
    expect(report).not.toHaveBeenCalled();
    for (const [next, reason] of [
      ["{}", "allowlist_missing_or_invalid"],
      [
        JSON.stringify({ ...JSON.parse(config()), expiresAt: new Date(tick - 1).toISOString() }),
        "allowlist_deadline_expired",
      ],
      [
        JSON.stringify({
          ...JSON.parse(config()),
          expiresAt: new Date(tick + 7_200_000).toISOString(),
        }),
        "allowlist_deadline_too_far",
      ],
      [
        JSON.stringify({ ...JSON.parse(config()), clientIdSha256: "2".repeat(64) }),
        "allowlist_digest_mismatch",
      ],
    ] as const) {
      value = next;
      report.mockClear();
      expect(await verify(request(), report)).toBe("denied");
      expect(report).toHaveBeenCalledExactlyOnceWith(reason);
    }
  });
  it("fails closed on revoked, missing or expired projection and on unavailable keys", async () => {
    let value = config();
    const verify = fixture(async () => value);
    expect(await verify(request())).toBe("admitted");
    value = "{}";
    expect(await verify(request())).toBe("denied");
    value = JSON.stringify({
      ...JSON.parse(config()),
      expiresAt: new Date(tick - 1).toISOString(),
    });
    expect(await verify(request())).toBe("denied");
    value = JSON.stringify({
      ...JSON.parse(config()),
      expiresAt: new Date(tick + 7_200_000).toISOString(),
    });
    expect(await verify(request())).toBe("denied");
    expect(await fixture(async () => "")(request())).toBe("unmatched");
    const next = "synthetic-rotated-machine.access";
    value = JSON.stringify({
      ...JSON.parse(config()),
      clientIdSha256: createHash("sha256").update(next).digest("hex"),
    });
    expect(await verify(request())).toBe("denied");
    expect(await verify(request({ common_name: next }))).toBe("admitted");
    value = "";
    expect(await verify(request({ common_name: next }))).toBe("denied");
    expect(await verify(request())).toBe("denied");
    expect(
      await fixture(
        async () => config(),
        () => tick,
        async () => new Response("", { status: 503 }),
      )(request()),
    ).toBe("denied");
  });
});

describe("fixed Test machine request scope", () => {
  const version = "a".repeat(64);
  it.each([
    ["GET", "/design"],
    ["GET", "/design/projects/p/files/index.html"],
    ["GET", "/design/projects/p/conversations/c/files/index.html"],
    ["GET", "/__od/registry"],
    ["GET", `/__od/releases/design/${version}/App.js`],
    ["GET", `/api/design/__od_frame/${version}/index.html`],
    ["GET", "/assets/app-abcdefgh.js"],
    ["GET", "/fonts/a.woff2"],
    ["POST", "/api/design/api/projects"],
    ["POST", "/api/design/api/projects/p/upload"],
    ["PUT", "/api/design/api/projects/p/tabs"],
    ["DELETE", "/api/design/api/projects/p"],
    ["GET", "/api/design/api/projects/p/preview/scope123/index.html"],
    ["GET", "/api/design/api/projects/p/preview-url?file=index.html"],
    ["OPTIONS", "/api/design/api/projects/p/preview/scope123/theme.css"],
    ["GET", "/studios/game"],
    ["GET", "/api/game/healthz"],
    ["GET", "/motion/explore"],
  ])("allows only scoped %s %s", (method, path) =>
    expect(designMachineRoute(new URL(DESIGN_MACHINE_ORIGIN + path), method)).toBeDefined(),
  );
  it.each([
    ["GET", "/api/motion/projects"],
    ["GET", "/motion-api/projects"],
    ["GET", "/api/projects"],
    ["POST", "/api/game/healthz"],
    ["GET", "/game/old-id"],
    ["GET", "/game/app"],
    ["GET", "/motion/project/real"],
    ["POST", "/auth/login"],
    ["GET", "/mcp"],
    ["POST", "/__od/visitor-consent"],
    ["GET", "/__od/pr-preview"],
    ["POST", "/api/design/api/agents"],
    ["POST", "/api/design/api/projects/p/files"],
    ["GET", "/api/design/api/projects/p/credentials"],
    ["GET", "/api/design/api/projects/p/%2fraw/index.html"],
    ["GET", "/api/design/api/projects/p/preview-url?file=../../x.htm"],
    ["GET", "/api/design/api/projects/p/preview-url?file=index.html&file=theme.css"],
    ["GET", `/__od/releases/design/${version}/App.js.map`],
  ])("denies unneeded %s %s", (method, path) =>
    expect(designMachineRoute(new URL(DESIGN_MACHINE_ORIGIN + path), method)).toBeUndefined(),
  );
  it("does not scope a different host", () =>
    expect(designMachineRoute(new URL("https://other.invalid/design"), "GET")).toBeUndefined());
  it("restricts an admitted machine before all other routes and strips its credentials", async () => {
    const forwarded: Request[] = [];
    const consentChoice = vi.fn<(request: Request) => Promise<Response>>(
      async () => new Response(null, { status: 404 }),
    );
    const audit = vi.spyOn(console, "log").mockImplementation(() => {});
    const realHuman = accessVerifier(
      issuer,
      async () => Response.json({ keys: [jsonKey] }),
      () => tick,
    );
    try {
      const options: GatewayOptions = {
        deployment: "test",
        registry: {
          products: [
            { name: "motion", serviceUrl: "http://motion.internal" },
            { name: "design", serviceUrl: "http://design.internal" },
          ],
          appDelivery: ["design"],
        },
        shellDir: "unused",
        appStore: "unused",
        appPointers: new Map([
          [
            "design",
            async () => {
              throw new Error("not needed");
            },
          ],
        ]),
        designTest: async () => false,
        statisticsConsent: { audience: async () => undefined, choice: consentChoice },
        designMachine: async (r) =>
          r.headers.get("cf-access-jwt-assertion") === "machine" ? "admitted" : "unmatched",
        fetch: async (r) => {
          forwarded.push(r);
          return Response.json({ ok: true });
        },
      };
      const app = createGateway(options);
      const headers = {
        "cf-access-jwt-assertion": "machine",
        "cf-access-client-id": "fixture",
        "cf-access-client-secret": "fixture-secret",
        cookie: "fixture=1",
        authorization: "fixture",
      };
      expect(
        (await app.request(DESIGN_MACHINE_ORIGIN + "/api/design/api/projects", { headers })).status,
      ).toBe(200);
      for (const name of Object.keys(headers)) expect(forwarded[0]?.headers.has(name)).toBe(false);
      expect(
        await (await app.request(DESIGN_MACHINE_ORIGIN + "/__od/registry", { headers })).json(),
      ).toMatchObject({ products: [{ name: "motion" }, { name: "design" }] });
      for (const path of [
        "/api/motion/projects",
        "/auth/login",
        "/api/game/healthz",
        "/api/design/api/mcp",
        "/__od/visitor-consent",
        STATISTICS_CONSENT_PATH,
      ])
        expect((await app.request(DESIGN_MACHINE_ORIGIN + path, { headers })).status).toBe(403);
      expect((await app.request("https://other.invalid/design", { headers })).status).toBe(403);
      expect(consentChoice).not.toHaveBeenCalled();
      expect((await app.request(DESIGN_MACHINE_ORIGIN + STATISTICS_CONSENT_PATH)).status).toBe(404);
      expect(consentChoice).toHaveBeenCalledTimes(1);
      expect(forwarded).toHaveLength(1);
      expect((await app.request(DESIGN_MACHINE_ORIGIN + "/api/motion/projects")).status).toBe(200);
      expect(forwarded).toHaveLength(2);

      const real = createGateway({
        ...options,
        registry: { ...options.registry, links: { gameTestFixture: "/game/app" } },
        designMachine: fixture(),
        designTest: (r) => realHuman(r, audience),
      });
      const machineHeader = request().headers;
      const scalarMachineHeader = request({ aud: audience }).headers;
      const invalidAudienceHeader = request({ aud: "synthetic-wrong-audience" }).headers;
      const retiredHeader = request({ common_name: "historical-machine.access" }).headers;
      const humanHeader = request({
        common_name: undefined,
        sub: "synthetic-human",
        email: "synthetic@example.invalid",
      }).headers;
      const denyHeader = request({ exp: tick / 1000 }).headers;
      const api = DESIGN_MACHINE_ORIGIN + "/api/design/api/projects";
      expect((await real.request(api, { headers: machineHeader })).status).toBe(200);
      expect((await real.request(api, { headers: scalarMachineHeader })).status).toBe(200);
      expect(
        (
          await real.request(DESIGN_MACHINE_ORIGIN + "/api/motion/projects", {
            headers: scalarMachineHeader,
          })
        ).status,
      ).toBe(403);
      expect((await real.request(api, { headers: invalidAudienceHeader })).status).toBe(403);
      expect((await real.request(api, { headers: humanHeader })).status).toBe(200);
      expect((await real.request(api, { headers: denyHeader })).status).toBe(403);
      expect((await real.request(api, { headers: retiredHeader })).status).toBe(403);
      expect(
        (
          await real.request(DESIGN_MACHINE_ORIGIN + "/api/motion/projects", {
            headers: retiredHeader,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await real.request(DESIGN_MACHINE_ORIGIN + "/api/game/healthz", {
            headers: machineHeader,
          })
        ).status,
      ).toBe(200);
      const plainApi = api.replace("https://", "http://");
      expect((await real.request(plainApi, { headers: machineHeader })).status).toBe(403);
      const albHeaders = new Headers(machineHeader);
      albHeaders.set("x-forwarded-proto", "https");
      expect((await real.request(plainApi, { headers: albHeaders })).status).toBe(200);
      expect(audit.mock.calls.map((x) => x[0]).join(" ")).not.toContain("fixture-secret");
      expect(audit).toHaveBeenCalledWith(expect.stringContaining('"event":"design_test_machine"'));
      expect(audit).toHaveBeenCalledWith(
        JSON.stringify({
          event: "design_test_machine",
          decision: "deny",
          route: "design",
          reason: "jwt_expired",
        }),
      );
      expect(audit).toHaveBeenCalledWith(
        JSON.stringify({
          event: "design_test_machine",
          decision: "deny",
          route: "outside-scope",
          reason: "route_scope",
        }),
      );
      expect(audit).toHaveBeenCalledWith(
        JSON.stringify({
          event: "design_test_machine",
          decision: "deny",
          route: "design",
          reason: "jwt_audience_scalar_mismatch",
        }),
      );
      const machineLogs = audit.mock.calls
        .map((x) => x[0])
        .filter((x) => typeof x === "string" && x.includes('"event":"design_test_machine"'))
        .join(" ");
      expect(machineLogs).not.toContain(client);
      expect(machineLogs).not.toContain("synthetic-wrong-audience");
      expect(machineLogs).not.toContain(audience);
      expect(machineLogs).not.toContain("synthetic@example.invalid");
      expect(machineLogs).not.toContain("fixture-secret");
      expect(() => createGateway({ ...options, deployment: "prod" })).toThrow("Design requires");
    } finally {
      audit.mockRestore();
    }
  });
});
