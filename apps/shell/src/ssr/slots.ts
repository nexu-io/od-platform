import {
  isPlainObject,
  isProductName,
  type JsonValue,
  type ProductViewProps,
} from "@opendesignai/contracts";
import { createContext, type ComponentType } from "react";

export type StreamSlot = { name: string; path: string };
export type StreamPlan = { slots: StreamSlot[]; alphaRemote?: string };
export type StreamView = ComponentType<ProductViewProps>;
export type StreamContent = {
  View: StreamView;
  data: JsonValue;
  handoff?: string;
  json?: string;
};
type SlotReader = (clientOnly?: boolean) => StreamContent | null;

export type StreamHydration = {
  pending: () => boolean;
  subscribe: (notify: () => void) => () => void;
  complete: (name: string) => void;
  finish: () => void;
};

export const StreamContext = createContext<{
  href: string;
  active: boolean;
  locale: string;
  hydration?: StreamHydration;
  slots: (StreamSlot & { read: SlotReader })[];
} | null>(null);

export function stateId(name: string) {
  return `od-stream-state-${name}`;
}

export function readStreamPlan(value: unknown): StreamPlan | undefined {
  if (!isPlainObject(value) || !Array.isArray(value.slots) || value.slots.length > 2) return;
  const slots: StreamSlot[] = [];
  for (const slot of value.slots as unknown[]) {
    if (
      !isPlainObject(slot) ||
      typeof slot.name !== "string" ||
      !isProductName(slot.name) ||
      typeof slot.path !== "string" ||
      !slot.path.startsWith("/") ||
      slots.some(({ name }) => name === slot.name)
    )
      return;
    slots.push({ name: slot.name, path: slot.path });
  }
  const remote = value.alphaRemote;
  const alphaRemote = typeof remote === "string" && loopbackRemote(remote) ? remote : undefined;
  return { slots, ...(alphaRemote && { alphaRemote }) };
}

export function loopbackRemote(value: string) {
  const url = URL.parse(value);
  return (
    !!url &&
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search
  );
}
