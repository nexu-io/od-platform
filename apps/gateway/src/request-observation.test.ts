import { once } from "node:events";
import { createServer, get, type IncomingHttpHeaders } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { observeRequest } from "./request-observation.ts";

const registry = { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] };

async function observed(
  options: Partial<GatewayOptions>,
  run: (base: string, events: () => Record<string, unknown>[]) => Promise<void>,
) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const app = createGateway({ registry, ...options });
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((incoming, response) => {
    observeRequest(incoming, response, undefined);
    return handle(incoming, response);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () =>
      log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>),
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    log.mockRestore();
  }
}

function request(url: string, headers: IncomingHttpHeaders = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    get(url, { headers }, (response) => {
      response.resume();
      response.once("end", resolve);
      response.once("error", reject);
    }).once("error", reject);
  });
}

it("emits a privacy-minimized completed event with a bounded host", async () => {
  await observed({}, async (base, events) => {
    await request(`${base}/healthz?token=FAKE_PRIVATE_ID`, {
      host: "apps-test.powerformer.net",
      "user-agent": "FAKE_PRIVATE_ID",
      cookie: "session=FAKE_PRIVATE_ID",
    });
    await vi.waitFor(() => expect(events()).toHaveLength(1));
    expect(JSON.stringify(events())).not.toContain("FAKE_PRIVATE_ID");
    expect(events()).toMatchObject([
      {
        event: "http_request_lifecycle",
        route_namespace: "shell",
        expected_route_id: "gateway.health",
        host_group: "apps",
        method: "GET",
        status: 200,
        outcome: "completed",
        identity_coverage: "not_collected",
      },
    ]);
  });
});

it("distinguishes a client abort before headers", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await observed(
    {
      deployment: "test",
      testFeature: async () => {
        entered.resolve();
        await release.promise;
        return { value: false, reason: "DISABLED" };
      },
    },
    async (base, events) => {
      const client = get(`${base}${FEATURE_PROBE_PATH}`);
      client.on("error", () => {});
      await entered.promise;
      client.destroy();
      try {
        await vi.waitFor(() =>
          expect(events()).toMatchObject([{ outcome: "aborted", status: null }]),
        );
      } finally {
        release.resolve();
      }
    },
  );
});

it.each(["disconnect", "stream_error"])("finalizes pipelined responses on %s", async (scenario) => {
  const entered = Promise.withResolvers<void>();
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  let calls = 0;
  await observed(
    {
      fetch: async () => {
        calls += 1;
        if (calls === 2) entered.resolve();
        return calls === 1 ? first.promise : second.promise;
      },
    },
    async (base, events) => {
      const client = connect(Number(new URL(base).port), "127.0.0.1");
      client.on("error", () => {});
      try {
        await once(client, "connect");
        client.write(
          "GET /api/motion/first HTTP/1.1\r\nHost: localhost\r\n\r\nGET /api/motion/second HTTP/1.1\r\nHost: localhost\r\n\r\n",
        );
        await entered.promise;
        if (scenario === "disconnect") client.destroy();
        else {
          let body = "";
          client.on("data", (chunk: Buffer) => {
            body += chunk.toString();
          });
          first.resolve(new Response("first"));
          const ready = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
          second.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode("second-stream"));
                  ready.resolve(controller);
                },
              }),
            ),
          );
          const controller = await ready.promise;
          await vi.waitFor(() => {
            if (!body.includes("second-stream"))
              throw new Error("waiting for second response body");
          });
          controller.error(new Error("fixture stream failure"));
        }
        const expected =
          scenario === "disconnect"
            ? [
                { outcome: "aborted", status: null },
                { outcome: "aborted", status: null },
              ]
            : [
                { outcome: "completed", status: 200 },
                { outcome: "stream_error", status: 200 },
              ];
        await vi.waitFor(() => expect(events()).toMatchObject(expected));
      } finally {
        client.destroy();
        first.resolve(new Response("fixture"));
        second.resolve(new Response("fixture"));
      }
    },
  );
});
