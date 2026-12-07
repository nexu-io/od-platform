import { expect, test } from "@playwright/test";
import { createGateway } from "../../apps/gateway/src/app.ts";

test("the shell sends the gateway's service routes to the gateway", async ({ request }) => {
  const registry = await request.get("/__od/registry");
  expect(await registry.json()).toHaveProperty("products");

  const gateway = createGateway({ registry: { products: [] } });
  const productRoute = "/:product/*";
  const api = gateway.routes
    .find(({ path }) => path.endsWith(productRoute))
    ?.path.slice(0, -productRoute.length);
  expect(api).toBeTruthy();
  const prefixes = gateway.routes
    .filter(
      ({ method, path }) =>
        method === "ALL" && path !== "/*" && path.endsWith("/*") && !path.includes(":"),
    )
    .map(({ path }) => path.slice(0, -2))
    .filter((path) => path !== api);
  for (const path of [
    ...prefixes,
    `${api}/projects?limit=5`,
    "/auth/callback",
    "/oauth/token",
    "/.well-known/oauth-protected-resource/mcp",
    "/connect/config?host=mcp",
    "/mcp-ui/template-recommendations/index.html",
    "/install.md?source=shell",
  ]) {
    const response = await request.get(path);
    expect.soft(response.status(), path).toBe(502);
    expect.soft(await response.text(), path).toContain('"error":"upstream_unavailable"');
  }
  for (const path of [`${api}`, `${api}?limit=5`, `${api}/unknown`]) {
    const response = await request.get(path);
    expect.soft(response.status(), path).toBe(404);
    expect.soft(await response.text(), path).toContain('"error":"product_disabled"');
  }

  const page = await request.get("/mcp-other/sse", { headers: { accept: "text/html" } });
  expect(page.headers()["content-type"]).toContain("text/html");
});
