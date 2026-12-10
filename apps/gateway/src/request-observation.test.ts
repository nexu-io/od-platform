import { once } from "node:events";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import { createGateway } from "./app.ts";
import { observeRequest } from "./request-observation.ts";

it("records the independent route intent, actual gateway match and upstream status without raw input", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const app = createGateway({
    registry: { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] },
    fetch: async () => new Response(null, { status: 404 }),
  });
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((request, response) => {
    observeRequest(request, response, undefined);
    return handle(request, response);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cases = [
      ["/healthz", "shell", "gateway.health", "gateway.health", true, 200, null],
      [
        "/motion/editor/FAKE_PRIVATE_ID",
        "motion_web",
        "shell.document",
        "unmatched",
        false,
        404,
        null,
      ],
      ["/motion/unknown/FAKE_PRIVATE_ID", "motion_web", null, "unmatched", false, 404, null],
      ["/api/motion/projects/FAKE_PRIVATE_ID", "motion_api", null, "proxy.api", true, 404, 404],
      ["/mcp", "mcp", "proxy.mcp", "proxy.mcp", true, 404, 404],
      ["/__od/unknown/FAKE_PRIVATE_ID", "shell", null, "unmatched", false, 404, null],
    ] as const;
    for (const [path, group, expected, route, matched, status, upstream] of cases) {
      log.mockClear();
      await new Promise<void>((resolve, reject) => {
        get(
          `${base}${path}?token=FAKE_PRIVATE_ID`,
          {
            headers: { "User-Agent": "FAKE_PRIVATE_ID", Cookie: "session=FAKE_PRIVATE_ID" },
          },
          (response) => {
            response.resume();
            response.once("end", resolve);
            response.once("error", reject);
          },
        ).once("error", reject);
      });
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
      const line = String(log.mock.calls[0]?.[0]);
      expect(line).not.toContain("FAKE_PRIVATE_ID");
      expect(JSON.parse(line)).toMatchObject({
        event: "http_request_completed",
        status,
        upstream_status: upstream,
        route_namespace: group,
        expected_route_id: expected,
        route_id: route,
        route_matched: matched,
        outcome: "completed",
      });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    log.mockRestore();
  }
});
