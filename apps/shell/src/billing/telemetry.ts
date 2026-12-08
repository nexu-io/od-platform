import type { TrackEvent, UpgradeAttribution } from "@opendesignai/contracts";
import fields from "../../../../registry/tracking/billing-fields.json" with { type: "json" };
import { type Properties, validProperty } from "../tracking/schema.ts";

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

type FieldRule = string | readonly string[];
// @temporary legacy-tracking-policy
const common = new Map<string, FieldRule>(Object.entries(fields.common));
const byEvent = new Map(
  Object.entries(fields.optional).map(([event, rules]) => [
    event,
    new Map<string, FieldRule>(Object.entries(rules)),
  ]),
);

function billingField(event: string, key: string, value: unknown) {
  if (!validProperty(value) || typeof value !== "string") return false;
  const rule = byEvent.get(event)?.get(key) ?? common.get(key);
  if (rule === undefined) return false;
  if (typeof rule !== "string") return rule.includes(value);
  switch (rule) {
    case "uuid":
      return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value);
    case "slug":
      return /^(?=.{1,64}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u.test(value);
    case "code":
      return /^[A-Za-z0-9_.-]{1,128}$/u.test(value);
    default:
      return false;
  }
}

export function billingEvent(
  event: "ui_click" | "surface_view" | "entitlement_refresh_result",
  required: Properties,
  optional: Record<string, unknown>,
): TrackEvent {
  const properties = { ...required };
  for (const [key, value] of Object.entries(optional)) {
    if (billingField(event, key, value)) {
      Object.assign(properties, { [key]: value });
    }
  }
  return { event, properties };
}
