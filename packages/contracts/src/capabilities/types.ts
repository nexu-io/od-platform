import type { CapabilityId } from "../capability-id.ts";

/** Type-level description of one method: its params and the `data` of a successful result. */
export type MethodSpec = { params: object; result: unknown };

/**
 * Type-level description of one capability version. `methods` maps method names to their
 * params and result; `events` maps event names to their payloads.
 */
export type CapabilitySpec = {
  methods: Record<string, MethodSpec>;
  events: Record<string, unknown>;
};

/** Runtime description of one capability version, used for descriptors, hosts and the SDK. */
export interface CapabilityDefinition {
  id: CapabilityId;
  methods: readonly string[];
  optionalMethods?: readonly string[];
  events: readonly string[];
}
