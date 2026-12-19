import { BlockList } from "node:net";
import { request } from "node:http";
import { once } from "node:events";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { studioLegacyTestOrigin, studioTestGateway } from "../../../registry/studio.ts";
import { client, siteUpstream } from "../../../scripts/lib/production-site-fixture.ts";
import { targets } from "./rehearsal.ts";
import { studioHandler } from "./studio-site.ts";

const preview = "/design/catalog/templates/saas-landing/preview/example.html";
const skills = "/design/catalog/skills";
const kits = "/brand-kits/catalog";

async function catalogFixture() {
  const range = new BlockList();
  range.addAddress("127.0.0.1");
  const host = new URL(studioTestGateway).host;
  const studio = {
    host,
    publicOrigin: studioLegacyTestOrigin,
    trusted: [range],
    redirects: new Map<string, string>(),
  };
  const send = vi.fn<(req: Request) => Promise<Response>>();
  const handler = studioHandler(
    { deployment: "test", testTarget: "sm", registry: { products: [] }, fetch: send },
    { test: true, testTarget: "sm", motion: false, game: false, forward: true, trusted: [range] },
    studio,
    () => undefined,
  );
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.all("*", handler);
  const server = await siteUpstream(
    getRequestListener(app.fetch, { overrideGlobalObjects: false }),
  );
  async function read(suffix: string, method = "GET") {
    const path = "/studio/_api/site/motion-api" + suffix;
    const req = request(server.address, {
      path,
      method,
      headers: {
        host,
        "x-forwarded-for": client,
        "x-forwarded-host": new URL(studioLegacyTestOrigin).host,
        "x-forwarded-proto": "https",
        "x-original-uri": path,
        cookie: "om_session=game",
        authorization: "Bearer ignored",
      },
    });
    const result = once(req, "response");
    req.end();
    const [res] = (await result) as [import("node:http").IncomingMessage];
    res.resume();
    return res;
  }
  return { ...server, read, send };
}

it.each([preview, skills, kits])(
  "only serves anonymous read requests to %s on sm",
  async (path) => {
    using fixture = await catalogFixture();
    for (const method of ["GET", "HEAD"]) {
      const mime = path === preview ? "text/html" : "application/json";
      fixture.send.mockResolvedValueOnce(
        new Response("ok", {
          headers: {
            "content-type": mime + "; charset=utf-8",
            "set-cookie": "om_session=new",
          },
        }),
      );
      const result = await fixture.read(path + "?thumb=1", method);
      expect(result.statusCode).toBe(200);
      expect(result.headers["set-cookie"]).toBeUndefined();
      expect(result.headers["x-content-type-options"]).toBe("nosniff");
      expect(result.headers["content-security-policy"]).toBe(
        path === preview ? "sandbox allow-scripts; frame-ancestors 'self'" : undefined,
      );
      const sent = fixture.send.mock.lastCall![0];
      expect(sent.url).toBe(targets.sm.service + "/motion-api" + path + "?thumb=1");
      expect(sent.method).toBe(method);
      expect(sent.headers.has("cookie")).toBe(false);
      expect(sent.headers.has("authorization")).toBe(false);
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"])
      expect((await fixture.read(path, method)).statusCode).toBe(404);
    expect((await fixture.read(path + "/extra")).statusCode).toBe(404);
    expect(fixture.send).toHaveBeenCalledTimes(2);
  },
);

it("rejects alternate preview files, upstream redirects and mislabeled responses", async () => {
  using fixture = await catalogFixture();
  expect((await fixture.read(preview.replace("example.html", "other.html"))).statusCode).toBe(404);
  fixture.send.mockResolvedValueOnce(new Response("wrong"));
  expect((await fixture.read(preview)).statusCode).toBe(502);
  fixture.send.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "/studio/" } }),
  );
  expect((await fixture.read(skills)).headers.location).toBeUndefined();
});
