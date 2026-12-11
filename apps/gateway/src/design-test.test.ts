import { describe, expect, it, vi } from "vitest";
import { createGateway, type GatewayOptions } from "./app.ts";

const designRegistry = {
  products: [
    { name: "motion", serviceUrl: "http://motion.internal" },
    { name: "design", serviceUrl: "http://design.internal" },
  ],
  appDelivery: ["design"],
};
const DESIGN_TEST_HOST = "apps-test.powerformer.net";
const fixed = "https://" + DESIGN_TEST_HOST;

function options(overrides: Partial<GatewayOptions> = {}): GatewayOptions {
  return {
    deployment: "test",
    registry: designRegistry,
    shellDir: "unused",
    appStore: "unused",
    appPointers: new Map([
      [
        "design",
        async () => {
          throw new Error("Unused Test pointer");
        },
      ],
    ]),
    designTest: async () => true,
    ...overrides,
  };
}

describe("fixed Test Design admission", () => {
  it("fails closed without a verifier, or outside Test", () => {
    const noVerifier = options();
    delete noVerifier.designTest;
    expect(() => createGateway(noVerifier)).toThrow("Design requires");
    expect(() => createGateway(options({ deployment: "prod" }))).toThrow("Design requires");
    expect(() => createGateway(options({ deployment: "staging" }))).toThrow("Staging requires");
  });

  it("does not admit Design when disabled or from another host", async () => {
    const verifier = vi.fn<(request: Request) => Promise<boolean>>(async () => true);
    const upstream = vi.fn<(request: Request) => Promise<Response>>(async () =>
      Response.json({ ok: true }),
    );
    const app = createGateway(options({ designTest: verifier, fetch: upstream }));
    expect((await app.request("https://other.invalid/api/design/api/projects")).status).toBe(404);
    expect((await app.request("https://other.invalid/design")).status).toBe(404);
    expect(
      (await app.request("https://other.invalid/__od/releases/design/version/App.js")).status,
    ).toBe(404);
    const registry = await (await app.request("https://other.invalid/__od/registry")).json();
    expect(registry).toMatchObject({ products: [{ name: "motion" }] });
    expect(verifier).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
    const disabled = createGateway({
      deployment: "test",
      registry: { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] },
    });
    expect((await disabled.request(fixed + "/api/design/api/projects")).status).toBe(404);
  });

  it("blocks all explicit surface paths when Access is not verified", async () => {
    const upstream = vi.fn<(request: Request) => Promise<Response>>(async () =>
      Response.json({ ok: true }),
    );
    const app = createGateway(options({ designTest: async () => false, fetch: upstream }));
    for (const path of [
      "/design",
      "/design/projects/p/files/index.html",
      "/api/design/api/projects",
      "/__od/releases/design/rev/App.js",
    ]) {
      expect((await app.request(fixed + path)).status).toBe(403);
    }
    expect(upstream).not.toHaveBeenCalled();
    const registry = await app.request(fixed + "/__od/registry");
    expect(registry.headers.get("cache-control")).toBe("no-store");
    expect(await registry.json()).toMatchObject({ products: [{ name: "motion" }] });
    const verified = createGateway(options());
    expect(await (await verified.request(fixed + "/__od/registry")).json()).toMatchObject({
      products: [{ name: "motion" }, { name: "design" }],
    });
  });

  it("passes only safe headers to Design while preserving regular Motion forwarding", async () => {
    const captured: Request[] = [];
    const app = createGateway(
      options({
        fetch: async (request) => {
          captured.push(request);
          return new Response("ok", { headers: { "set-cookie": "synthetic=true" } });
        },
      }),
    );
    const headers = {
      Cookie: "synthetic=client",
      Authorization: "Bearer synthetic",
      "Cf-Access-Jwt-Assertion": "synthetic",
      "Cf-Access-Authenticated-User-Email": "synthetic@example.invalid",
      "X-Od-Workspace-Id": "synthetic",
      Origin: fixed,
      "X-Od-Preview-Scope-Renewal": "1",
      "Content-Type": "application/json",
    };
    const admitted = await app.request(fixed + "/api/design/api/projects", {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(admitted.status).toBe(200);
    expect(admitted.headers.has("set-cookie")).toBe(false);
    const design = captured[0]!;
    expect(design.headers.get("origin")).toBe(fixed);
    expect(design.headers.get("x-forwarded-host")).toBe(DESIGN_TEST_HOST);
    expect(design.headers.get("x-forwarded-proto")).toBe("https");
    expect(design.headers.get("x-od-preview-scope-renewal")).toBe("1");
    for (const header of [
      "cookie",
      "authorization",
      "cf-access-jwt-assertion",
      "cf-access-authenticated-user-email",
      "x-od-workspace-id",
    ]) {
      expect(design.headers.has(header)).toBe(false);
    }
    const motion = await app.request(fixed + "/api/motion/projects", { headers });
    expect(motion.status).toBe(200);
    expect(captured[1]?.headers.get("authorization")).toBe("Bearer synthetic");
  });
});
