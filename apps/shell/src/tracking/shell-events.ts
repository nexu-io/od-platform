import { storageKey, type TrackEvent } from "@opendesignai/contracts";
import type { Shell } from "../shell.ts";
import { installRum } from "./rum.ts";
import { loadStudioEvents } from "./schema.ts";
import { startSentry } from "./sentry.ts";
import { CONSENT_KEY } from "./tracking.ts";

const errorNames = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AbortError",
  "NetworkError",
  "TimeoutError",
  "ModelContextMissingError",
  "NonError",
  "unknown",
  "OtherError",
]);

const errorCap = 50;

function errorName(reason: unknown) {
  if (!(reason instanceof Error) && !(reason instanceof DOMException)) return "NonError";
  return errorNames.has(reason.name) ? reason.name : "OtherError";
}

function warnDelivery() {
  if (import.meta.env.DEV) console.warn("[od-shell] Telemetry delivery failed");
}

export function installShellTelemetry(shell: Shell) {
  const { tracking } = shell;
  const { diagnostics } = tracking;
  const capture = (event: TrackEvent) => {
    void shell.trackShell(event).catch(warnDelivery);
  };
  const flush = () => {
    void tracking.flushOnHide().catch(warnDelivery);
  };

  const rum = installRum(shell, startSentry(shell.telemetry.sentry, tracking.allowed));
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey("shell", CONSENT_KEY) || event.key === null)
      tracking.syncConsent();
  });
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });

  let errors = 0;
  let rejections = 0;
  let filteredAborts = 0;
  let filteredAssets = 0;

  window.addEventListener("error", (event) => {
    if (!(event instanceof ErrorEvent)) return;
    errors += 1;
    if (errors === errorCap + 1)
      capture({ event: "error_cap_reached", properties: { count: errors } });
    if (errors > errorCap) return;
    const error_name = errorName(event.error);
    capture({
      event: "unhandled_error",
      properties: { error_name, lineno: event.lineno ?? 0, colno: event.colno ?? 0 },
    });
    diagnostics.record("unhandled_error", error_name);
  });

  window.addEventListener("unhandledrejection", ({ reason }: PromiseRejectionEvent) => {
    const error_name = errorName(reason);
    if (error_name === "AbortError") {
      filteredAborts += 1;
      if (filteredAborts === 1 || filteredAborts % 100 === 0) {
        capture({
          event: "abort_rejection_filtered",
          properties: { total_filtered: filteredAborts },
        });
      }
      return;
    }
    if (isAssetError(reason)) {
      filteredAssets += 1;
      if (filteredAssets === 1 || filteredAssets % 100 === 0) {
        capture({
          event: "composition_asset_error_filtered",
          properties: { error_name, total_filtered: filteredAssets },
        });
      }
      return;
    }
    if (reason instanceof Error && isExtensionStack(reason.stack)) return;
    rejections += 1;
    if (rejections === errorCap + 1)
      capture({ event: "rejection_cap_reached", properties: { count: rejections } });
    if (rejections > errorCap) return;
    capture({ event: "unhandled_promise_rejection", properties: { error_name } });
    diagnostics.record("unhandled_rejection", error_name);
  });

  capture({ event: "session_start" });
  return {
    ...rum,
    uncheckedTraversal(traversal: { from: string; fromHasIndex: boolean; toHasIndex: boolean }) {
      const { from, fromHasIndex, toHasIndex } = traversal;
      const event = "traversal_without_index";
      void loadStudioEvents()
        .then((studioEvents) => {
          if (!studioEvents?.has(event)) {
            diagnostics.record(
              "traversal-without-index",
              `from_has_index=${fromHasIndex} to_has_index=${toHasIndex}`,
            );
            return;
          }
          return shell.trackShell(
            {
              event,
              properties: { from_has_index: fromHasIndex, to_has_index: toHasIndex },
            },
            from,
          );
        })
        .catch(warnDelivery);
    },
  };
}

function isExtensionStack(stack: string | undefined) {
  const urls = stack?.match(/(?:https?|chrome-extension|moz-extension):\/\//g);
  return urls?.length ? urls.every((url) => url.endsWith("-extension://")) : false;
}

function isAssetError(reason: unknown) {
  return (
    (reason instanceof DOMException && reason.name === "EncodingError") ||
    (typeof MediaError !== "undefined" &&
      reason instanceof MediaError &&
      reason.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED)
  );
}
