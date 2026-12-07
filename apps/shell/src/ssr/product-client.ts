import type { ProductHydrateModule } from "@opendesignai/contracts";
import type { ComponentProps } from "react";
import type { ShellProduct } from "../products/catalog.ts";
import {
  stateId,
  type StreamContent,
  type StreamContext,
  type StreamHydration,
  type StreamPlan,
  type StreamSlot,
  type StreamView,
} from "./slots.ts";

export function createClientStream(
  plan: StreamPlan,
  href: string,
  locale: string,
  products: ShellProduct[],
): NonNullable<ComponentProps<typeof StreamContext.Provider>["value"]> {
  return {
    href,
    active: true,
    locale,
    hydration: trackHydration(plan),
    slots: plan.slots.map((slot, index) => ({
      ...slot,
      read: clientSlot(
        slot,
        products.find(({ name }) => name === slot.name),
        plan.alphaRemote,
        index > 0,
      ),
    })),
  };
}

function trackHydration(plan: StreamPlan): StreamHydration {
  const awaiting = new Set(plan.slots.map(({ name }) => name));
  const listeners = new Set<() => void>();
  const deadline = setTimeout(finish, 7500);
  function finish() {
    awaiting.clear();
    clearTimeout(deadline);
    for (const notify of listeners) notify();
  }
  return {
    pending: () => awaiting.size > 0,
    finish,
    subscribe(notify) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    complete(name) {
      if (awaiting.delete(name) && awaiting.size === 0) finish();
    },
  };
}

function clientSlot(
  slot: StreamSlot,
  product: ShellProduct | undefined,
  remote: string | undefined,
  preview: boolean,
) {
  const hydrate = readContent(slot.name, load);
  const mountPreview = readContent(slot.name, () => load(null));
  return (clientOnly = false) => {
    if (clientOnly) return mountPreview(null);
    const seed = document.getElementById(stateId(slot.name))?.textContent;
    return seed ? hydrate(seed) : null;
  };

  async function load(seed: string | null | undefined): Promise<StreamContent> {
    const entry = product?.manifest?.od.app?.hydrate;
    const source = product?.source?.stream;
    if (!entry || source?.expose !== entry.expose) throw new Error("Missing product hydrate entry");
    let mod: unknown;
    if (seed && remote && slot.name === "alpha") {
      const module = import("./federation-client.ts");
      try {
        mod = await Promise.race([
          module.then(({ loadAlphaClient }) => loadAlphaClient(remote, entry.expose)),
          new Promise((_, reject) => {
            const deadline = AbortSignal.timeout(2500);
            deadline.addEventListener("abort", () => reject(deadline.reason), { once: true });
          }),
        ]);
      } catch {
        if (!preview) throw new Error("Product hydrate remote unavailable");
      }
    }
    mod ??= await source.load();
    const { View, handoff } = mod as Partial<ProductHydrateModule<StreamView>>;
    if (typeof View !== "function") throw new Error("Invalid product hydrate entry");
    return {
      View,
      data: seed ? (JSON.parse(seed) as StreamContent["data"]) : null,
      ...(seed && { json: seed }),
      ...(typeof handoff === "string" && CSS.supports(`selector(${handoff})`) && { handoff }),
    };
  }
}

function readContent(name: string, load: (seed: string | null) => Promise<StreamContent>) {
  let pending: Promise<void> | undefined;
  let result: StreamContent | null = null;
  let settled = false;
  return (seed: string | null) => {
    if (settled) return result;
    pending ??= load(seed).then(
      (value) => {
        result = value;
        settled = true;
      },
      () => {
        console.warn("od-platform shell: product hydration entry unavailable", name);
        settled = true;
      },
    );
    throw pending;
  };
}
