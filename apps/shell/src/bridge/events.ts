import {
  hostErr,
  hostOk,
  parseEventTopic,
  provideCapability,
  SHELL_EVENT_NAMESPACE,
  type JsonValue,
} from "@opendesignai/contracts";
import type { Sessions } from "../products/sessions.ts";
import { createProductBridge } from "./product-bridge.ts";

export function createEvents(sessions: Sessions) {
  const provider = provideCapability(
    "events@1",
    {
      publish: ({ topic, payload }, host) => {
        const parsed = typeof topic === "string" ? parseEventTopic(topic) : null;
        if (!parsed) return hostErr("INVALID_PARAMS", "topic must be <namespace>:<name>");
        if (parsed.namespace !== host.product) {
          return hostErr(
            "POLICY_DENIED",
            `${host.product} may publish only under ${host.product}:`,
          );
        }
        const data = payload ?? null;
        return hostOk({
          delivered:
            sessions.broadcast("events@1", topic, data) + shell.emit("events@1", topic, data),
        });
      },
    },
    { acceptEvent: (event) => parseEventTopic(event) !== null },
  );
  const shell = createProductBridge(SHELL_EVENT_NAMESPACE, [provider]);
  return {
    provider,
    subscribe: (topic: string, listener: (payload: unknown) => void) =>
      shell.bridge.subscribe("events@1", topic, listener),
    publish: (event: string, payload: JsonValue) =>
      shell.bridge.invoke("events@1", "publish", {
        topic: `${SHELL_EVENT_NAMESPACE}:${event}`,
        payload,
      }),
  };
}
