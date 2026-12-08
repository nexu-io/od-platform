import type { TrackEvent, UpgradeAttribution } from "@opendesignai/contracts";
import { type Properties, matchesEventSpec } from "../tracking/schema-validation.ts";

import { shellEvents } from "../tracking/shell-schema.ts";

function code(value: string | undefined) {
  return value
    ?.trim()
    .replace(/[^A-Za-z0-9_.-]/gu, "_")
    .slice(0, 128);
}

function slug(value: string | undefined) {
  return value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 64);
}

export function entitlementFields(
  hookId: string | undefined,
  entryId: string,
  context: UpgradeAttribution | undefined,
  campaignId?: string,
  placement?: string,
) {
  return {
    hook_id: hookId,
    entry_id: entryId,
    gate_reason: context?.gateReason,
    user_plan: code(context?.userPlan?.toLowerCase()),
    modality: context?.modality,
    studio_id: slug(context?.studioId),
    scene_id: slug(context?.sceneId),
    model_provider: slug(context?.modelProvider),
    model_id: code(context?.modelId),
    campaign_id: campaignId,
    placement,
  };
}

export function billingEvent(
  event: "ui_click" | "surface_view" | "entitlement_refresh_result",
  required: Properties,
  optional: Record<string, unknown>,
): TrackEvent {
  const properties = { ...required };
  for (const [key, value] of Object.entries(optional)) {
    if (matchesEventSpec(shellEvents.get(event), { ...required, [key]: value })) {
      Object.assign(properties, { [key]: value });
    }
  }
  return { event, properties };
}
