import type { CapabilityId, FeatureDecision, FeatureObservation } from "@opendesignai/contracts";
import type { ShellSdk } from "./index.ts";
import { shellAssetPrefix } from "./feature-prefix.ts";
import { shellFetch } from "./fetch.ts";

const off: FeatureDecision = { value: false, reason: "DISABLED" };
const error: FeatureDecision = { value: false, reason: "ERROR" };
const interval = 5_000;

function parse(body: unknown): FeatureDecision {
  if (typeof body !== "object" || body === null) return error;
  const { value, reason, generation, digest } = body as Record<string, unknown>;
  if (value === false && reason !== "STATIC") {
    if (reason !== "DISABLED" && reason !== "FLAG_NOT_FOUND" && reason !== "ERROR") return error;
    if (generation === undefined && digest === undefined) return { value, reason };
  } else if (value !== true || reason !== "STATIC") return error;
  if (
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    typeof digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    return error;
  return { value, reason, generation, digest };
}

/** @deprecated Test QA probe only; new consumers use createProductFeatures. */
export function subscribeFeatureDecision(
  sdk: ShellSdk,
  nodeId: string,
  listener: (decision: FeatureDecision) => void,
  options?: { capability?: CapabilityId; report?: (event: FeatureObservation) => void },
): () => void {
  listener({ ...off });
  if (
    typeof document === "undefined" ||
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(nodeId) ||
    !sdk.available("session@1")
  )
    return () => {};
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let sessionAllowed = true;
  let previous = off;
  let registration: FeatureDecision | undefined;
  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }
  function deliver(decision: FeatureDecision) {
    if (JSON.stringify(previous) === JSON.stringify(decision)) return;
    previous = decision;
    listener({ ...decision });
  }
  function poll() {
    if (disposed || request || !sessionAllowed || document.visibilityState !== "visible") return;
    const controller = new AbortController();
    request = controller;
    function finish(decision: FeatureDecision, missing = false) {
      if (request !== controller || disposed) return;
      cancel();
      if (document.visibilityState !== "visible") return deliver(off);
      if (!missing) timer = setTimeout(poll, interval);
      if (decision.generation !== undefined) {
        if (
          registration?.generation !== undefined &&
          (decision.generation < registration.generation ||
            (decision.generation === registration.generation &&
              decision.digest !== registration.digest))
        ) {
          decision = error;
        } else registration = decision;
      }
      if (decision.value && options?.capability && !sdk.available(options.capability))
        decision = { ...decision, value: false, reason: "DISABLED" };
      deliver(decision);
      try {
        options?.report?.({ ...decision, nodeId, observedAt: new Date().toISOString() });
      } catch {
        console.warn("[od-shell-sdk] Feature observation failed");
      }
    }
    timer = setTimeout(() => finish(error), interval);
    void shellFetch(`${shellAssetPrefix()}/__od/features/v1/${nodeId}`, {
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        finish(response.ok ? parse(await response.json()) : error, response.status === 404);
      })
      .catch(() => finish(error));
  }
  function restart() {
    if (disposed) return;
    cancel();
    deliver(off);
    poll();
  }
  let unsubscribe: () => void;
  try {
    unsubscribe = sdk.bridge.subscribe("session@1", "accountChanged", (account) => {
      sessionAllowed = (account as { state?: unknown } | null)?.state === "signed-in";
      restart();
    });
  } catch {
    return () => {};
  }
  document.addEventListener("visibilitychange", restart);
  poll();
  return () => {
    disposed = true;
    cancel();
    document.removeEventListener("visibilitychange", restart);
    unsubscribe();
  };
}
