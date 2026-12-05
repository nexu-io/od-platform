/**
 * `billing@1`: plan and balance, plan limits, and the shell's upgrade and checkout flows.
 * Products render their own gates from this data; the shell owns the modals and the
 * pricing pages.
 */
import type { CapabilityDefinition } from "./types.ts";

export type BillingSummary = {
  /** False when billing could not be read; products must not show upgrade prompts then. */
  available: boolean;
  /** Lower-case plan id, e.g. `free`, `go`, `plus`, `pro`, `max`. */
  plan?: string;
  balance?: string | null;
  /** Quota left in the tightest window, when the plan has one. */
  quota?: { window: "5h" | "7d"; remainingPercent: number; resetsAt: string | null };
  mediaEntitlement?: "included" | "not-included" | "unknown";
};

export type ResolutionTier = "1K" | "2K" | "4K";

export type UpgradeAttribution = {
  modelId?: string;
  modelProvider?: string;
  modality?: "image" | "video" | "audio";
  studioId?: string;
  sceneId?: string;
  gateReason?:
    | "guest_signin"
    | "plan_locked"
    | "insufficient_credits"
    | "quota_exhausted"
    | "resolution_locked"
    | "session_expired"
    | "other";
  userPlan?: string;
  campaignId?: string;
  placement?: string;
};

export type UpgradeRequest = {
  /** `guest` asks a signed-out user to sign in; `upgrade` offers a better plan. */
  mode: "guest" | "upgrade";
  /** Entitlement touchpoint id used for attribution, e.g. `studio_free_gate`. */
  hookId: string;
  triggerLabel?: string;
  returnTo?: string;
  entryId?: string;
  attribution?: UpgradeAttribution;
};

export type CheckoutRequest = {
  /**
   * Pricing or billing page to open; the shell picks its default when omitted. The shell
   * checks it against an allowlist of billing origins (`POLICY_DENIED` otherwise).
   */
  url?: string;
  hookId?: string;
  entryId?: string;
  attribution?: UpgradeAttribution;
};

export type BillingV1 = {
  methods: {
    getSummary: { params: { refresh?: boolean }; result: BillingSummary };
    getResolutionCap: { params: { modelId?: string }; result: { cap: ResolutionTier | null } };
    /** Shows the shell's entitlement modal. `opened: false` when the shell cannot show it. */
    openUpgrade: { params: UpgradeRequest; result: { opened: boolean } };
    /**
     * Opens pricing or billing outside the app and refreshes the summary when the user comes
     * back (`summaryChanged`). The shell may reject URLs it does not trust (`POLICY_DENIED`).
     */
    openCheckout: { params: CheckoutRequest; result: { opened: boolean } };
  };
  events: {
    summaryChanged: BillingSummary;
  };
};

export const BILLING_V1: CapabilityDefinition = {
  id: "billing@1",
  methods: ["getSummary", "getResolutionCap", "openUpgrade", "openCheckout"],
  events: ["summaryChanged"],
};
