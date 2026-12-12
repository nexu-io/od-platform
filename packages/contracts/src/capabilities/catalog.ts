/** The v1 capability catalog: every capability id the platform defines, typed and at runtime. */
import type { HostCapabilityDescriptor, HostCapabilityStatus } from "../bridge.ts";
import { parseCapabilityId, type CapabilityId } from "../capability-id.ts";
import { BILLING_V1, type BillingV1 } from "./billing.ts";
import { CAMPAIGNS_V1, type CampaignsV1 } from "./campaigns.ts";
import { CHROME_V1, type ChromeV1 } from "./chrome.ts";
import { EVENTS_V1, type EventsV1 } from "./events.ts";
import { I18N_V1, type I18nV1 } from "./i18n.ts";
import { MODELS_V1, type ModelsV1 } from "./models.ts";
import { PROJECTS_V1, type ProjectsV1 } from "./projects.ts";
import { SESSION_V1, type SessionV1 } from "./session.ts";
import { STORAGE_V1, type StorageV1 } from "./storage.ts";
import { TRACKING_V1, type TrackingV1 } from "./tracking.ts";
import type { CapabilityDefinition } from "./types.ts";

/** Capability id → its type-level spec. New capabilities and majors are added here. */
export type CapabilityRegistry = {
  "session@1": SessionV1;
  "billing@1": BillingV1;
  "tracking@1": TrackingV1;
  "i18n@1": I18nV1;
  "storage@1": StorageV1;
  "projects@1": ProjectsV1;
  "chrome@1": ChromeV1;
  "events@1": EventsV1;
  "models@1": ModelsV1;
  "campaigns@1": CampaignsV1;
};

export type KnownCapabilityId = keyof CapabilityRegistry;

/** Every capability this contract version defines. */
export const CAPABILITIES_V1: readonly CapabilityDefinition[] = [
  SESSION_V1,
  BILLING_V1,
  TRACKING_V1,
  I18N_V1,
  STORAGE_V1,
  PROJECTS_V1,
  CHROME_V1,
  EVENTS_V1,
  MODELS_V1,
  CAMPAIGNS_V1,
];

/** Capabilities a shell may leave out; products should list them as optional. */
export const OPTIONAL_CAPABILITIES_V1: readonly CapabilityId[] = ["models@1", "campaigns@1"];

export function capabilityDefinition(id: string): CapabilityDefinition | undefined {
  return CAPABILITIES_V1.find((definition) => definition.id === id);
}

/** The descriptor a host returns from `capabilities()` for a definition. */
export function describeCapability(
  definition: CapabilityDefinition,
  status: HostCapabilityStatus = "available",
): HostCapabilityDescriptor {
  const parsed = parseCapabilityId(definition.id);
  return {
    name: parsed?.name ?? definition.id,
    version: `${parsed?.major ?? 0}.0.0`,
    status,
    methods: [...definition.methods],
    events: [...definition.events],
  };
}
