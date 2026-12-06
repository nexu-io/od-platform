import { expect, test } from "@playwright/test";
import { createGateway } from "../../apps/gateway/src/app.ts";

test("the shell sends the gateway's service routes to the gateway", async ({ request }) => {
  const registry = await request.get("/__od/registry");
  expect(await registry.json()).toHaveProperty("products");

  const gateway = createGateway({ registry: { products: [] } });
  const prefixes = gateway.routes
    .filter(
      ({ method, path }) =>
        method === "ALL" && path !== "/*" && path.endsWith("/*") && !path.includes(":"),
    )
    .map(({ path }) => path.slice(0, -2));
  for (const path of [
    ...prefixes,
    "/api?limit=5",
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

  const page = await request.get("/mcp-other/sse", { headers: { accept: "text/html" } });
  expect(page.headers()["content-type"]).toContain("text/html");
});
