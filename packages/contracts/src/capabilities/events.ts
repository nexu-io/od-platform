/**
 * `events@1`: publish and subscribe between products and the shell, replacing custom
 * events on `window`. Topics are `<namespace>:<name>`; a product publishes only under its
 * own name (`motion:agents-changed`) and may subscribe to any topic. The `shell` namespace
 * is reserved for the host. Subscribe with `bridge.subscribe("events@1", topic, callback)`.
 */
import type { JsonValue } from "../json.ts";
import type { CapabilityDefinition } from "./types.ts";

/** Source of the pattern every topic matches. */
export const EVENT_TOPIC_PATTERN: string = "^([a-z][a-z0-9-]*):([a-z0-9][a-z0-9.-]*)$";

export const SHELL_EVENT_NAMESPACE = "shell";

const EVENT_TOPIC = new RegExp(EVENT_TOPIC_PATTERN);

export function parseEventTopic(topic: string): { namespace: string; name: string } | null {
  const match = EVENT_TOPIC.exec(topic);
  if (!match?.[1] || !match[2]) return null;
  return { namespace: match[1], name: match[2] };
}

export type EventsV1 = {
  methods: {
    /**
     * Delivers `payload` to every subscriber of `topic`. `POLICY_DENIED` when the topic is
     * outside the caller's namespace; `INVALID_PARAMS` when it is malformed.
     */
    publish: { params: { topic: string; payload?: JsonValue }; result: { delivered: number } };
  };
  /** Topics are dynamic; every subscription callback receives the published payload. */
  events: Record<string, JsonValue>;
};

export const EVENTS_V1: CapabilityDefinition = {
  id: "events@1",
  methods: ["publish"],
  events: [],
};
