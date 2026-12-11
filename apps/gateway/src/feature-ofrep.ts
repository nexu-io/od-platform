import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { HttpBindings } from "@hono/node-server";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { OFREP_BULK_PATH, FEATURE_EVENTS_PATH } from "../../../registry/feature-protocol.ts";
import { STATISTICS_CONSENT_ORIGIN } from "../../../registry/statistics-consent.ts";
import { FEATURE_PROBE } from "../../../registry/feature-probe.ts";
import { isRecord, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { createTestFeatureDecision } from "./feature-decision.ts";
import type { ReleaseAudience } from "./pointers/model.ts";
import { noteGatewayRoute } from "./request-observation.ts";

type FeatureService = ReturnType<typeof createTestFeatureDecision>;
type Service = Pick<FeatureService, "evaluate" | "revision">;
type Audience = (request: Request) => Promise<ReleaseAudience | undefined>;
type Timing = (phase: "admission" | "evaluation", durationMs: number) => void;

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

function sameOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  return (
    (!site || site === "same-origin" || site === "none") &&
    (!origin ||
      origin === url.origin ||
      (origin === STATISTICS_CONSENT_ORIGIN && url.host === new URL(origin).host))
  );
}

async function namespace(request: Request) {
  if (
    request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "application/json" ||
    !request.body
  )
    return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4096) return;
      body += decoder.decode(part.value, { stream: true });
    }
    const parsed: unknown = JSON.parse(body + decoder.decode());
    const context = isRecord(parsed) && parsed.context;
    if (!isRecord(context)) return;
    const product = context.product;
    if (typeof product === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(product)) return product;
  } catch {
    // fail-open: malformed input becomes a 400 without logging caller data.
    return null;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export function registerFeatureOfrep(
  app: Hono<{ Bindings: HttpBindings }>,
  service: Service | undefined,
  audience: Audience | undefined,
  timing: Timing | undefined,
  draining: (() => boolean) | undefined,
) {
  app.post(OFREP_BULK_PATH, async (c) => {
    noteGatewayRoute(c);
    const request = c.req.raw;
    if (!sameOrigin(request))
      return c.json({ errorDetails: "Cross-origin request denied" }, 403, headers);
    const product = await namespace(request);
    if (!product)
      return c.json(
        { errorDetails: "Invalid evaluation context", errorCode: "INVALID_CONTEXT" },
        400,
        headers,
      );
    let flags: unknown[] = [];
    if (product === MOTION_PRODUCT) {
      const started = performance.now();
      const admissionRequest = new Request(request.url, {
        headers: request.headers,
        signal: request.signal,
      });
      const admitted = await audience?.(admissionRequest).catch(() => {
        console.warn("od-platform gateway: feature admission failed");
        return undefined;
      });
      timing?.("admission", performance.now() - started);
      const decision = await (async () => {
        if (!service || admitted?.statisticsConsent !== true || admitted.subject.kind !== "account")
          return undefined;
        const evaluationStarted = performance.now();
        try {
          return await service.evaluate({ accountId: admitted.subject.id, organizations: [] });
        } catch {
          return { value: false, reason: "ERROR" as const };
        } finally {
          timing?.("evaluation", performance.now() - evaluationStarted);
        }
      })();
      flags = [
        {
          key: FEATURE_PROBE,
          ...(decision?.reason === "ERROR"
            ? { errorCode: "GENERAL" }
            : { value: decision?.value === true, reason: decision?.value ? "STATIC" : "DISABLED" }),
        },
      ];
    }
    const body = JSON.stringify({ flags });
    const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    const responseHeaders = { ...headers, ETag: etag };
    const validators = request.headers.get("if-none-match")?.split(",") ?? [];
    if (validators.some((tag) => tag.trim().replace(/^W\//u, "") === etag || tag.trim() === "*"))
      return c.body(null, 304, responseHeaders);
    return c.body(body, 200, { ...responseHeaders, "Content-Type": "application/json" });
  });

  let streams = 0;
  app.get(FEATURE_EVENTS_PATH, (c) => {
    noteGatewayRoute(c);
    if (!sameOrigin(c.req.raw)) return c.body(null, 403, headers);
    if (streams >= 128) return c.body(null, 429, { ...headers, "Retry-After": "5" });
    c.header("X-Accel-Buffering", "no");
    streams++;
    const controller = new AbortController();
    const deadline = AbortSignal.any([controller.signal, c.req.raw.signal]);
    const timer = setTimeout(() => controller.abort(), 60_000).unref();
    const response = streamSSE(c, async (stream) => {
      let released = false;
      function release() {
        if (released) return;
        released = true;
        clearTimeout(timer);
        streams--;
      }
      stream.onAbort(() => {
        controller.abort();
        release();
      });
      const abort = () => stream.abort();
      deadline.addEventListener("abort", abort, { once: true });
      if (deadline.aborted) abort();
      try {
        let previous: string | undefined;
        let lastSent = -Infinity;
        while (!deadline.aborted) {
          if (draining?.()) break;
          const revision = service?.revision() ?? "unavailable";
          if (revision !== previous || performance.now() - lastSent >= 2_500) {
            await stream.writeSSE({
              event:
                previous === undefined
                  ? "connected"
                  : revision === previous
                    ? "heartbeat"
                    : "refresh",
              data: "{}",
            });
            previous = revision;
            lastSent = performance.now();
          }
          await delay(1_000, undefined, { signal: deadline });
        }
      } catch {
        // fail-open: disconnection ends the stream; clients revalidate through OFREP.
      } finally {
        deadline.removeEventListener("abort", abort);
        release();
      }
    });
    response.headers.set("Cache-Control", headers["Cache-Control"]);
    return response;
  });
}
