import type { ErrorEvent, StackFrame, init } from "@sentry/browser";
import type { Shell } from "../shell.ts";

let initialization: Promise<void> | undefined;
type SentryOptions = NonNullable<Parameters<typeof init>[0]>;
type TransactionEvent = Parameters<NonNullable<SentryOptions["beforeSendTransaction"]>>[0];

export function startSentry(settings: Shell["telemetry"]["sentry"], allowed: () => boolean) {
  if (!settings?.dsn) return;
  const { dsn, environment, release, tracesSampleRate = 0 } = settings;
  if (!URL.canParse(dsn) || !/^\w+$/.test(new URL(dsn).username)) return;
  initialization ??= import("@sentry/browser")
    .then((sdk) => {
      let errors = 0;
      sdk.init({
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
      });
      sdk.setTag("app_surface", "shell-web");
    })
    .catch(() => {
      if (import.meta.env.DEV) console.warn("[od-shell] Sentry initialization failed");
    });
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
  if (url.origin === location.origin && /^\/assets\/[A-Za-z0-9._-]+\.[cm]?js$/.test(url.pathname)) {
    return `${url.origin}${url.pathname}`;
  }
}
