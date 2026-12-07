import type { CapabilityId } from "@opendesignai/contracts";

/** @internal Exported for its tests; knip --production ignores it. */
export interface SessionEntry {
  emit(capability: CapabilityId, event: string, payload: unknown): number;
  captureScroll?(): void;
  /** Settles when the product has unmounted and its bridge is closed. */
  disposed: Promise<void>;
}

export interface Sessions {
  register(product: string, entry: SessionEntry): () => void;
  /** The product with a live mount, if any. */
  mounted(): string | null;
  subscribe(listener: () => void): () => void;
  emit(product: string, capability: CapabilityId, event: string, payload: unknown): void;
  broadcast(capability: CapabilityId, event: string, payload: unknown): number;
  captureScroll(product: string): void;
  whenUnmounted(product: string): Promise<void>;
}

export function createSessions(): Sessions {
  const live = new Map<string, Set<SessionEntry>>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    register(product, entry) {
      const set = live.get(product) ?? new Set();
      set.add(entry);
      live.set(product, set);
      notify();
      return () => {
        set.delete(entry);
        if (set.size === 0 && live.get(product) === set) {
          live.delete(product);
          notify();
        }
      };
    },
    mounted: () => [...live.keys()].at(-1) ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(product, capability, event, payload) {
      for (const entry of live.get(product) ?? []) entry.emit(capability, event, payload);
    },
    broadcast(capability, event, payload) {
      const entries = [...live.values()].flatMap((set) => [...set]);
      return entries.reduce((total, entry) => total + entry.emit(capability, event, payload), 0);
    },
    captureScroll(product) {
      for (const entry of live.get(product) ?? []) entry.captureScroll?.();
    },
    async whenUnmounted(product) {
      await Promise.all([...(live.get(product) ?? [])].map((entry) => entry.disposed));
    },
  };
}
