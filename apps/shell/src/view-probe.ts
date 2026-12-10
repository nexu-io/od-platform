import {
  isProductRoute,
  hostErr,
  hostOk,
  isPlainObject,
  type HostCapabilityProvider,
} from "@opendesignai/contracts";
import type { HistoryCoordinator } from "./routing/history.ts";

export function createViewProbe(
  history: Pick<HistoryCoordinator, "href" | "subscribe">,
  dataset: DOMStringMap,
) {
  let href = history.href();
  let generation = 0;
  function clear() {
    delete dataset.odViewStable;
    delete dataset.odViewProduct;
    delete dataset.odViewRoute;
    delete dataset.odViewParams;
  }
  history.subscribe(() => {
    const next = history.href();
    if (next === href) return;
    href = next;
    generation += 1;
    clear();
  });
  function report(
    product: string,
    at: string,
    view: { route: string; params: Record<string, unknown> } | null,
  ) {
    if (at !== history.href()) return;
    if (view === null) {
      if (dataset.odViewProduct === product) clear();
      return;
    }
    clear();
    dataset.odViewProduct = product;
    dataset.odViewRoute = view.route;
    dataset.odViewParams = JSON.stringify(view.params);
    dataset.odViewStable = "true";
  }
  return {
    report,
    product(product: string, active: () => boolean) {
      let presented = false;
      let pending:
        | { at: string; view: NonNullable<Parameters<typeof report>[2]>; generation: number }
        | undefined;
      const provider: HostCapabilityProvider = {
        id: "viewProbe@1",
        methods: {
          reportView({ href: at, view }) {
            if (
              typeof at !== "string" ||
              (view !== null &&
                (!isPlainObject(view) ||
                  typeof view.route !== "string" ||
                  !view.route ||
                  !isPlainObject(view.params)))
            )
              return hostErr("INVALID_PARAMS", "Expected href and a view or null");
            if (
              !active() ||
              at !== history.href() ||
              !isProductRoute(product, at.split(/[?#]/, 1)[0] ?? "")
            )
              return hostOk(null);
            if (view === null) {
              pending = undefined;
              report(product, at, null);
            } else if (presented) {
              report(product, at, view as NonNullable<Parameters<typeof report>[2]>);
            } else {
              pending = { at, view: view as NonNullable<Parameters<typeof report>[2]>, generation };
            }
            return hostOk(null);
          },
        },
      };
      return {
        provider,
        present() {
          presented = true;
          if (active() && pending?.generation === generation)
            report(product, pending.at, pending.view);
          pending = undefined;
        },
        dispose() {
          pending = undefined;
          if (dataset.odViewProduct === product) clear();
        },
      };
    },
  };
}
