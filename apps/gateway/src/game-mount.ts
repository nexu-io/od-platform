import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";

import mount from "../../../registry/game-mount.json" with { type: "json" };

export const GAME_TEST_SERVICE = mount.serviceUrl;
export const GAME_PARTITION = /^game-mount-[a-z0-9-]{1,48}$/u;

export function gamePointerApp(
  app: string,
  partition: string | undefined,
  environment: string | undefined,
  table: string | undefined,
  region: string | undefined,
) {
  if (app !== GAME_PRODUCT || partition === undefined) return app;
  if (
    environment !== "test" ||
    table !== "refly-test-od-release-pointers" ||
    region !== "us-east-1" ||
    !GAME_PARTITION.test(partition)
  )
    throw new Error("Invalid fixed Test Game pointer");
  return partition;
}

export function mountedReader(
  app: string,
  key: string,
  read: CurrentPointerReader,
): CurrentPointerReader {
  if (app === key) return read;
  return async () => {
    const pointer = await read();
    if (
      pointer.environment !== "test" ||
      pointer.app !== key ||
      app !== GAME_PRODUCT ||
      !pointer.generation
    )
      throw new Error("Missing isolated Game pointer");
    return { ...pointer, app };
  };
}

const publicPaths = new Map([
  ["/api/game/healthz", "/api/health/ready"],
  ["/api/game/games", "/cloud-api/games"],
  ["/api/game/games/external-feed", "/cloud-api/games/external-feed"],
  ["/api/game/agent-runtimes", "/cloud-api/agent-runtimes"],
]);

export async function readTestGame(
  request: Request,
  upstream: (request: Request) => Promise<Response>,
  timeout: number,
  observe: { start(): void; finish(result: Response | null): void },
) {
  const incoming = new URL(request.url);
  const path = publicPaths.get(incoming.pathname);
  const headers = { "Cache-Control": "no-store" };
  if (!path || request.method !== "GET") return new Response(null, { status: 404, headers });
  const target = new URL(path, GAME_TEST_SERVICE);
  for (const name of ["limit", "offset", "cursor", "locale", "category", "sort"]) {
    const value = incoming.searchParams.get(name);
    if (value !== null) target.searchParams.set(name, value);
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  observe.start();
  try {
    const result = await upstream(
      new Request(target, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.any([request.signal, deadline.signal]),
      }),
    );
    observe.finish(result);
    if (
      !result.ok ||
      !/^application\/json(?:\s*;|$)/iu.test(result.headers.get("content-type") ?? "")
    ) {
      await result.body?.cancel();
      return new Response(null, { status: result.status >= 400 ? result.status : 502, headers });
    }
    return new Response(result.body, {
      status: result.status,
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    observe.finish(null);
    return new Response(null, { status: deadline.signal.aborted ? 504 : 502, headers });
  } finally {
    clearTimeout(timer);
  }
}
