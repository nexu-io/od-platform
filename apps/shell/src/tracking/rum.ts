import type { PreloadOutcome } from "../chunk-reload.ts";
import { observeMount } from "../diagnostics.ts";
import type { Shell } from "../shell.ts";
import { navigationMetrics, samplesNavigation } from "./navigation-metrics.ts";
import type { startSentry } from "./sentry.ts";

const recoveryKey = "preload-recovery";
const seenKey = "preload-seen";
const recoveryWindow = 60_000;

type Sentry = NonNullable<Awaited<ReturnType<typeof startSentry>>>;
type RumClient = Pick<Sentry, "flush"> & {
  metrics: Pick<Sentry["metrics"], "count" | "distribution">;
};
type PreloadState = { unsaved: boolean; first_in_session: boolean };
type PreloadSource = "motion-release";

function warnDelivery() {
  if (import.meta.env.DEV) console.warn("[od-shell] RUM delivery failed");
}

function takeRecovery(storage: Shell["storage"]) {
  try {
    const marker = storage.get(recoveryKey, "session");
    if (!marker) return;
    storage.remove(recoveryKey, "session");
    const parts = /^(\d+):([01]):([01]):([01]):([a-z0-9-]{0,64})(?::(motion-release))?$/.exec(
      marker,
    );
    if (!parts) return;
    const age = Date.now() - Number(parts[1]);
    if (age >= 0 && age <= recoveryWindow) {
      return {
        unsaved: parts[2] === "1",
        first_in_session: parts[3] === "1",
        deferred: parts[4] === "1",
        product: parts[5],
        source: parts[6] === "motion-release" ? ("motion-release" as const) : undefined,
      };
    }
  } catch {
    // fail-open: an unreadable marker must not prevent the shell from starting.
    return undefined;
  }
}

export function installRum(shell: Shell, sentry: Promise<RumClient | undefined> | undefined) {
  const { allowed } = shell.tracking;
  const { storage } = shell;
  const recovery = takeRecovery(storage);
  let stopObservingMount: (() => void) | undefined;
  let sdk: RumClient | undefined;
  let seen = false;
  if (sentry) void sentry.then((client) => (sdk = client));

  function capture(record: (client: RumClient) => void) {
    const send = (client: RumClient | undefined) => {
      if (!client || !allowed()) return;
      try {
        record(client);
        void client.flush(2_000).catch(warnDelivery);
      } catch {
        warnDelivery();
      }
    };
    if (sdk) send(sdk);
    else void sentry?.then(send).catch(warnDelivery);
  }

  function countPreload(outcome: PreloadOutcome, state: PreloadState, source?: PreloadSource) {
    capture(({ metrics }) =>
      metrics.count("od.shell.preload_error", 1, {
        attributes: {
          unsaved: state.unsaved,
          first_in_session: state.first_in_session,
          outcome,
          ...(source && { source }),
        },
      }),
    );
  }

  const nav = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (sentry && allowed()) {
    if (recovery?.deferred) countPreload("reload", recovery, recovery.source);
    if (recovery?.product && nav?.type === "reload") {
      const pathname = location.pathname;
      const stopMount = observeMount(({ product, type }) => {
        stopObservingMount?.();
        if (
          type !== "mounted" ||
          product !== recovery.product ||
          performance.now() > recoveryWindow
        )
          return;
        capture(({ metrics }) =>
          metrics.count("od.shell.preload_retry_success", 1, {
            attributes: {
              unsaved: recovery.unsaved,
              outcome: "retry_success",
              ...(recovery.source && { source: recovery.source }),
            },
          }),
        );
      });
      const stopHistory = shell.history.subscribe(() => {
        if (location.pathname !== pathname) stopObservingMount?.();
      });
      stopObservingMount = () => {
        stopMount();
        stopHistory();
        stopObservingMount = undefined;
      };
    }
    if (nav && samplesNavigation(shell.telemetry.navigationSampleRate ?? 0.01)) {
      const onLoad = () => {
        // Navigation Timing publishes loadEventEnd after the load handlers return.
        setTimeout(() => {
          capture(({ metrics }) => {
            const { phases, attributes } = navigationMetrics(nav);
            for (const [phase, duration] of phases) {
              if (Number.isFinite(duration) && duration >= 0) {
                metrics.distribution(`od.shell.navigation.${phase}`, duration, {
                  unit: "millisecond",
                  attributes,
                });
              }
            }
          });
        }, 0);
      };
      if (document.readyState === "complete") onLoad();
      else window.addEventListener("load", onLoad, { once: true });
    }
  }

  const preloadError = (outcome: PreloadOutcome, source?: PreloadSource) => {
    stopObservingMount?.();
    if (!sentry || !allowed()) return;
    const mounted = shell.sessions.mounted();
    const unsaved = mounted !== null && shell.guards.get(mounted) !== null;
    const state = { unsaved, first_in_session: !seen };
    seen = true;
    try {
      state.first_in_session &&= storage.get(seenKey, "session") !== "1";
      if (state.first_in_session) storage.set(seenKey, "1", "session");
      if (outcome === "reload") {
        const path = location.pathname;
        const product =
          mounted ??
          shell.products.find(
            ({ basePath }) => path === basePath || path.startsWith(`${basePath}/`),
          )?.name ??
          "";
        const marker = `${Date.now()}:${+unsaved}:${+state.first_in_session}`;
        const suffix = source ? `${product}:${source}` : product;
        const sent = `${marker}:0:${suffix}`;
        if (sdk) {
          storage.set(recoveryKey, sent, "session");
          countPreload(outcome, state, source);
          return;
        }
        const pending = `${marker}:1:${suffix}`;
        storage.set(recoveryKey, pending, "session");
        let left = false;
        const onHide = () => (left = true);
        window.addEventListener("pagehide", onHide, { once: true });
        void sentry
          .then((client) => {
            window.removeEventListener("pagehide", onHide);
            if (!client || left || !allowed() || storage.get(recoveryKey, "session") !== pending)
              return;
            storage.set(recoveryKey, sent, "session");
            countPreload(outcome, state, source);
          })
          .catch(warnDelivery);
        return;
      }
    } catch {
      // fail-open: use in-page counting when storage is unavailable.
    }
    countPreload(outcome, state, source);
  };
  return {
    preloadError,
    releaseMismatch() {
      capture(({ metrics }) => metrics.count("od.shell.release_mismatch", 1));
    },
  };
}
