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

it("distinguishes a response stream error from a client abort", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await observed(
      {
        upstreamTimeoutMs: 20,
        fetch: async () => {
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("start"));
                setTimeout(() => controller.error(new Error("fixture stream failure")), 10);
              },
            }),
          );
        },
      },
      async (base, events) => {
        await expect(request(`${base}/api/motion/stream`)).rejects.toBeInstanceOf(Error);
        await vi.waitFor(() =>
          expect(events()).toMatchObject([{ status: 200, outcome: "stream_error" }]),
        );
      },
    );
  } finally {
    errors.mockRestore();
  }
});

it("finalizes every pipelined response when the socket disconnects", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  await observed(
    {
      fetch: async () => {
        if (++calls === 2) entered.resolve();
        await release.promise;
        return new Response("fixture");
      },
    },
    async (base, events) => {
      const client = connect(Number(new URL(base).port), "127.0.0.1");
      try {
        await once(client, "connect");
        client.write(
          "GET /api/motion/first HTTP/1.1\r\nHost: localhost\r\n\r\nGET /api/motion/second HTTP/1.1\r\nHost: localhost\r\n\r\n",
        );
        await entered.promise;
        client.destroy();
        await vi.waitFor(() =>
          expect(events()).toMatchObject([
            { outcome: "aborted", status: null },
            { outcome: "aborted", status: null },
          ]),
        );
      } finally {
        client.destroy();
        release.resolve();
      }
    },
  );
});
