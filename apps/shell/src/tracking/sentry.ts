import type { ErrorEvent, StackFrame, init } from "@sentry/browser";
import { shellAssetBase } from "../registry.ts";
import type { Shell } from "../shell.ts";
import { metricsRegistry } from "./metrics-registry.ts";

let initialization: Promise<typeof import("@sentry/browser") | undefined> | undefined;
type SentryOptions = NonNullable<Parameters<typeof init>[0]>;
type TransactionEvent = Parameters<NonNullable<SentryOptions["beforeSendTransaction"]>>[0];
const rumAttributeSets = new Map<string, ReadonlySet<string>>(
  metricsRegistry
    .filter(({ eventName }) => eventName.startsWith("od.shell."))
    .map(({ eventName, allowedAttributes }) => [eventName, new Set<string>(allowedAttributes)]),
);

function rumAttributes(name: string) {
  return rumAttributeSets.get(
    name.startsWith("od.shell.navigation.") ? "od.shell.navigation.${phase}" : name,
  );
}

export function startSentry(settings: Shell["telemetry"]["sentry"], allowed: () => boolean) {
  if (!settings?.dsn) return;
  const { dsn, environment, release, tracesSampleRate = 0 } = settings;
  if (!URL.canParse(dsn) || !/^\w+$/.test(new URL(dsn).username)) return;
  initialization ??= import("@sentry/browser")
    .then((sdk) => {
      let errors = 0;
      const client = sdk.init({
        dsn,
        ...(environment ? { environment } : {}),
        ...(release ? { release } : {}),
        tracesSampleRate,
        traceLifecycle: "static",
        sendClientReports: false,
        integrations: (defaults) => [
          ...defaults.filter(({ name }) => name !== "BrowserSession"),
          ...(tracesSampleRate > 0 ? [sdk.browserTracingIntegration()] : []),
        ],
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: false,
        },
        tracePropagationTargets: [],
        ignoreErrors: [/ResizeObserver loop/i],
        beforeBreadcrumb: () => null,
        beforeSend(event) {
          if (!allowed() || errors >= 50) return null;
          errors += 1;
          return sanitizeError(event);
        },
        beforeSendTransaction: (event) => (allowed() ? sanitizeTransaction(event) : null),
        beforeSendMetric: (metric) => (allowed() ? metric : null),
      });
      client?.on("beforeEnvelope", (envelope) => {
        for (const [header, payload] of envelope[1]) {
          if (
            header.type !== "trace_metric" ||
            typeof payload !== "object" ||
            !("items" in payload)
          )
            continue;
          for (const metric of payload.items) {
            const allowedAttributes = "name" in metric ? rumAttributes(metric.name) : undefined;
            if (!allowedAttributes) continue;
            // Sentry adds scope attributes after beforeSendMetric.
            metric.attributes = {
              ...Object.fromEntries(
                Object.entries(metric.attributes ?? {}).filter(([name]) =>
                  allowedAttributes.has(name),
                ),
              ),
              ...(environment && { "sentry.environment": { value: environment, type: "string" } }),
              ...(release && { "sentry.release": { value: release, type: "string" } }),
            };
          }
        }
      });
      sdk.setTag("app_surface", "shell-web");
      return sdk;
    })
    .catch(() => {
      if (import.meta.env.DEV) console.warn("[od-shell] Sentry initialization failed");
      return undefined;
    });
  return initialization;
}

function sanitizeError(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.request;
  delete event.extra;
  delete event.message;
  delete event.logentry;
  delete event.breadcrumbs;
  delete event.transaction;
  delete event.contexts;
  const values = event.exception?.values;
  if (values) {
    event.exception = {
      values: values.map(({ type, stacktrace }) => ({
        type: typeof type === "string" && /^[A-Za-z0-9_]{1,64}$/.test(type) ? type : "Error",
        ...(stacktrace?.frames
          ? { stacktrace: { frames: stacktrace.frames.map(sanitizeFrame) } }
          : {}),
      })),
    };
  }
  return event;
}

function sanitizeFrame({
  filename,
  function: name,
  lineno,
  colno,
  in_app,
}: StackFrame): StackFrame {
  const asset = assetPath(filename);
  return {
    ...(asset ? { filename: asset } : {}),
    ...(name && /^[A-Za-z0-9_.$]{1,128}$/.test(name) ? { function: name } : {}),
    ...(lineno !== undefined ? { lineno } : {}),
    ...(colno !== undefined ? { colno } : {}),
    ...(in_app !== undefined ? { in_app } : {}),
  };
}

function sanitizeTransaction(event: TransactionEvent): TransactionEvent {
  const trace = event.contexts?.trace;
  event.transaction = trace?.op === "pageload" ? "Shell page load" : "Shell navigation";
  delete event.user;
  delete event.request;
  delete event.extra;
  delete event.breadcrumbs;
  if (trace) {
    delete trace.data;
    delete trace.description;
    event.contexts = { trace };
  } else {
    delete event.contexts;
  }
  for (const span of event.spans ?? []) {
    delete span.description;
    span.data = {};
  }
  return event;
}

function assetPath(filename: string | undefined): string | undefined {
  if (!filename || !URL.canParse(filename, location.origin)) return;
  const url = new URL(filename, location.origin);
  const path =
    shellAssetBase && url.pathname.startsWith(shellAssetBase + "/")
      ? url.pathname.slice(shellAssetBase.length)
      : url.pathname;
  if (url.origin === location.origin && /^\/assets\/[A-Za-z0-9._-]+\.[cm]?js$/.test(path)) {
    return `${url.origin}${url.pathname}`;
  }
}
