import { createHmac, createSecretKey, randomBytes, type KeyObject } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import {
  PR_PREVIEW_COOKIE,
  PR_PREVIEW_HEADER,
  PR_PREVIEW_HOST,
  PR_PREVIEW_PATH,
} from "../../../registry/pr-preview.ts";
import { createGateway } from "./app.ts";

const registry = { products: [{ name: "alpha", serviceUrl: "http://alpha.internal" }] };
const paths = ["/pr/alpha/123", "/assets/release/app.js"];

const sign = (secret: KeyObject) =>
  createHmac("sha256", secret).update(`gr-a:${PR_PREVIEW_HOST}:fixture`).digest("hex");

function fixture() {
  const routes = new Hono<{ Bindings: HttpBindings }>();
  const handler = vi.fn<() => Response>(
    () => new Response("authorized preview", { headers: { "Cache-Control": "public" } }),
  );
  routes.get(paths[0]!, handler);
  routes.post(paths[0]!, handler);
  routes.get(paths[1]!, handler);
  const key = createSecretKey(randomBytes(32));
  const grant = sign(key);
  const verify = vi.fn<(request: Request, secret: KeyObject) => Promise<boolean>>(
    async (request: Request, secret: KeyObject) =>
      request.headers.get("cookie") === `${PR_PREVIEW_COOKIE}=${sign(secret)}` ||
      request.headers.get(PR_PREVIEW_HEADER) === sign(secret),
  );
  return {
    preview: { host: PR_PREVIEW_HOST, authorization: { key, verify }, routes },
    headers: { Cookie: `${PR_PREVIEW_COOKIE}=${grant}`, [PR_PREVIEW_HEADER]: grant },
    handler,
    verify,
  };
}

it("registers preview handlers only for a gr-a deployment with the dedicated host and key", async () => {
  const { preview, headers, handler, verify } = fixture();
  const gr = createGateway({ registry, deployment: "gr-a", prPreview: preview });
  for (const path of paths) {
    const authorized = await gr.request(`https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${path}`, {
      headers,
    });
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get("cache-control")).toBe("private, no-store");
    expect(authorized.headers.get("x-robots-tag")).toBe("noindex");
    expect(await authorized.text()).toBe("authorized preview");
  }
  expect(handler).toHaveBeenCalledTimes(2);
  expect(verify).toHaveBeenCalledTimes(2);
  const unauthenticated = await gr.request(
    `https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${paths[0]}`,
  );
  expect(unauthenticated.status).toBe(403);
  expect(unauthenticated.headers.get("cache-control")).toBe("private, no-store");
  expect(unauthenticated.headers.get("x-robots-tag")).toBe("noindex");
  expect(handler).toHaveBeenCalledTimes(2);
  const wrongAudience = await gr.request(`https://prod.example${PR_PREVIEW_PATH}${paths[0]}`, {
    headers,
  });
  expect(wrongAudience.status).toBe(404);
  expect(verify).toHaveBeenCalledTimes(3);
});

it("rejects the same valid gr-a grant and configuration in production before authorization or routing", async () => {
  const { preview, headers, handler, verify } = fixture();
  const grants = [
    { Cookie: headers.Cookie },
    { [PR_PREVIEW_HEADER]: headers[PR_PREVIEW_HEADER] },
    headers,
  ];
  const gr = createGateway({ registry, deployment: "gr-a", prPreview: preview });
  for (const grant of grants) {
    for (const path of paths) {
      const response = await gr.request(`https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${path}`, {
        headers: grant,
      });
      expect(response.status).toBe(200);
    }
  }
  handler.mockClear();
  verify.mockClear();
  const shellDir = await mkdtemp(join(tmpdir(), "od-pr-preview-"));
  const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    expect(request.headers.has(PR_PREVIEW_HEADER)).toBe(false);
    expect(request.headers.get("cookie")).toBe("ordinary_session=fixture");
    const upstreamHeaders = new Headers({ [PR_PREVIEW_HEADER]: "fixture" });
    upstreamHeaders.append("set-cookie", `${PR_PREVIEW_COOKIE}=fixture; Path=/`);
    upstreamHeaders.append("set-cookie", "ordinary_session=fixture; Path=/");
    return new Response("stable API", { headers: upstreamHeaders });
  });
  try {
    await writeFile(join(shellDir, "index.html"), "<!doctype html><title>Stable shell</title>");
    const gateway = createGateway({
      registry,
      deployment: "prod",
      prPreview: preview,
      shellDir,
      fetch,
    });
    expect(gateway.routes.some(({ path }) => path.startsWith(PR_PREVIEW_PATH))).toBe(false);
    let successes = 0;
    for (const host of [PR_PREVIEW_HOST, "prod.example"]) {
      for (const path of ["", ...paths]) {
        for (const method of ["GET", "HEAD", "POST"]) {
          for (const grant of grants) {
            const response = await gateway.request(`https://${host}${PR_PREVIEW_PATH}${path}`, {
              method,
              headers: { ...grant, Accept: "text/html" },
            });
            successes += Number(response.ok);
            expect(response.status).toBe(404);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            expect(response.headers.get("x-robots-tag")).toBe("noindex");
          }
        }
      }
    }
    expect(successes).toBe(0);
    const prodDocument = await gateway.request("https://prod.example/", { headers });
    expect(prodDocument.status).toBe(200);
    expect(await prodDocument.text()).toContain("Stable shell");
    const prodApi = await gateway.request("https://prod.example/api/alpha/status", {
      headers: { ...headers, Cookie: `ordinary_session=fixture; ${headers.Cookie}` },
    });
    expect(await prodApi.text()).toBe("stable API");
    expect(prodApi.headers.has(PR_PREVIEW_HEADER)).toBe(false);
    expect(prodApi.headers.getSetCookie()).toHaveLength(1);
    expect(prodApi.headers.getSetCookie()[0]).toContain("ordinary_session=fixture");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect((await gateway.request(`https://${PR_PREVIEW_HOST}/`, { headers })).status).toBe(404);
  } finally {
    await rm(shellDir, { recursive: true, force: true });
  }
});

it.each(["", "production", "test", "staging", "GR-A"])(
  "does not register routes for deployment %j",
  async (deployment) => {
    const { preview, headers, verify } = fixture();
    const gateway = createGateway({
      registry: deployment === "staging" ? { products: [] } : registry,
      deployment,
      prPreview: preview,
    });
    const response = await gateway.request(
      `https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${paths[0]}`,
      {
        headers,
      },
    );
    expect(response.status).toBe(404);
    expect(gateway.routes.some(({ path }) => path.startsWith(PR_PREVIEW_PATH))).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  },
);

it("fails closed if the independent preview configuration is absent, wrong-host or has a short key", async () => {
  const { preview, headers, verify } = fixture();
  for (const prPreview of [
    undefined,
    { ...preview, host: "prod.example" },
    { ...preview, authorization: { key: createSecretKey(randomBytes(31)), verify } },
  ]) {
    const gateway = createGateway({
      registry,
      deployment: "gr-a",
      ...(prPreview && { prPreview }),
    });
    expect(gateway.routes.some(({ path }) => path.startsWith(PR_PREVIEW_PATH))).toBe(false);
    const response = await gateway.request(
      `https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${paths[0]}`,
      {
        headers,
      },
    );
    expect(response.status).toBe(404);
  }
  expect(verify).not.toHaveBeenCalled();
});

it("rejects desktop requests on the legacy gr-a preview boundary", async () => {
  const { preview, headers, verify } = fixture();
  const gateway = createGateway({ registry, deployment: "gr-a", prPreview: preview });
  const result = await gateway.request(`https://${PR_PREVIEW_HOST}${PR_PREVIEW_PATH}${paths[0]}`, {
    headers: { ...headers, "User-Agent": "Electron/42" },
  });
  expect(result.status).toBe(404);
  expect(verify).not.toHaveBeenCalled();
});
