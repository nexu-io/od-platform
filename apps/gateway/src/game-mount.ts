import { designSite } from "../../../registry/design-delivery.ts";
import { isFixedCatalogueRead } from "./game-catalogue.ts";
import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import { MOTION_PRODUCT, TEST_MOTION_PARTITION } from "../../../registry/motion-delivery.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";

import mount from "../../../registry/game-mount.json" with { type: "json" };

export const fixedGame = mount.fixedServiceUrl;
export const GAME_TEST_SERVICE = mount.serviceUrl;
export const GAME_PARTITION = /^game-mount-[a-z0-9-]{1,48}$/u;

export function motionTestKey(
  partition: string,
  environment: string,
  table: string | undefined,
  region: string | undefined,
) {
  if (
    partition !== TEST_MOTION_PARTITION ||
    environment !== "test" ||
    table !== "refly-test-od-release-pointers" ||
    region !== "us-east-1"
  )
    throw new Error("Invalid Test Motion pointer");
  return partition;
}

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
      (!(app === GAME_PRODUCT && GAME_PARTITION.test(key)) &&
        !(app === "design" && designSite(key)) &&
        !(app === MOTION_PRODUCT && key === TEST_MOTION_PARTITION)) ||
      !pointer.generation
    )
      throw new Error(
        app === MOTION_PRODUCT
          ? "Missing isolated Motion pointer"
          : app === "design"
            ? "Missing isolated Design pointer"
            : "Missing isolated Game pointer",
      );
    return { ...pointer, app };
  };
}

const publicPaths = new Map([
  ["/api/game/healthz", "/api/health/ready"],
  ["/api/game/games", "/cloud-api/games"],
  ["/api/game/games/external-feed", "/cloud-api/games/external-feed"],
  ["/api/game/agent-runtimes", "/cloud-api/agent-runtimes"],
]);

const templatePath = `/games/${mount.template}`;
const card = `/api/game${templatePath}/card`;
const preview = `/api/game${templatePath}/preview-url`;

function publicTarget(incoming: URL) {
  const { pathname, searchParams } = incoming;
  if (pathname === card && !incoming.search)
    return new URL(`/cloud-api${templatePath}/card`, GAME_TEST_SERVICE);
  if (pathname === preview) {
    const warm = searchParams.get("warm");
    if (
      searchParams.get("kind") !== "template" ||
      searchParams.get("templatePublicationId") !== mount.publication ||
      (warm !== null && warm !== "1") ||
      searchParams.size !== (warm ? 3 : 2)
    )
      return;
    const target = new URL(`/cloud-api${templatePath}/preview-url`, GAME_TEST_SERVICE);
    target.searchParams.set("kind", "template");
    target.searchParams.set("templatePublicationId", mount.publication);
    if (warm) target.searchParams.set("warm", warm);
    return target;
  }
  const path = publicPaths.get(pathname);
  if (!path) return;
  return pagedTarget(incoming, path, GAME_TEST_SERVICE);
}

function pagedTarget({ searchParams }: URL, path: string, service: string) {
  const target = new URL(path, service);
  for (const name of ["limit", "offset", "cursor", "locale", "category", "sort"]) {
    const value = searchParams.get(name);
    if (value !== null) target.searchParams.set(name, value);
  }
  return target;
}

function matchesTemplate(pathname: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  if (pathname === card)
    return (
      data.id === mount.template &&
      data.source === "template" &&
      data.status === "published" &&
      data.templatePublicationId === mount.publication
    );
  if (data.kind !== "template" || data.isolated !== true || typeof data.url !== "string")
    return false;
  const url = new URL(data.url);
  return (
    url.origin === mount.previewOrigin &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith(`/motion-api${templatePath}/play/`) &&
    url.searchParams.get("templatePublicationId") === mount.publication
  );
}

export async function readTestGame(
  request: Request,
  upstream: (request: Request) => Promise<Response>,
  timeout: number,
  observe: { start(): void; finish(result: Response | null): void },
  catalogue?: { service: string; headers: Headers },
) {
  const incoming = new URL(request.url);
  const headers = { "Cache-Control": "no-store" };
  const target = catalogue
    ? isFixedCatalogueRead(request.method, incoming.pathname) &&
      pagedTarget(incoming, incoming.pathname, catalogue.service)
    : request.method === "GET" && publicTarget(incoming);
  if (!target) return new Response(null, { status: 404, headers });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  observe.start();
  try {
    const result = await upstream(
      new Request(target, {
        method: request.method,
        headers: catalogue?.headers ?? { Accept: "application/json" },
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
    let body: typeof result.body | string = result.body;
    if (incoming.pathname === card || incoming.pathname === preview) {
      const data = await result.json();
      if (!matchesTemplate(incoming.pathname, data))
        return new Response(null, { status: 502, headers });
      body = JSON.stringify(data);
    }
    return new Response(body, {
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
