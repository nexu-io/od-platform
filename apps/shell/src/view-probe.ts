import {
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
    clearProduct(product: string) {
      if (dataset.odViewProduct === product) clear();
    },
    provider(product: string, active: () => boolean): HostCapabilityProvider {
      return {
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
            if (active() && history.href().split(/[/?#]/)[1] === product) {
              report(product, at, view as Parameters<typeof report>[2]);
            }
            return hostOk(null);
          },
        },
      };
    },
  };
}
