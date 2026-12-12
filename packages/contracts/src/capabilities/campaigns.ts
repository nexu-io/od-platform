import type { CapabilityDefinition } from "./types.ts";

export type CampaignCta =
  | { kind: "pricing" | "console" | "checkout"; medium: string }
  | { kind: "path"; medium: string; to: string };

export type CampaignMedia = { kind: "image" | "video"; src: string };

export interface CampaignPlacement {
  campaignId: string;
  placement: string;
  startsAt: string;
  endsAt: string;
  copy: Record<string, string>;
  countdownEndsAt?: string;
  media?: CampaignMedia[];
  cta?: CampaignCta;
  href?: string;
}

export type CampaignsV1 = {
  methods: {
    list: {
      params: { placement?: string };
      result: { serverTime: string; placements: CampaignPlacement[] };
    };
    rememberCheckout?: {
      params: { hookId: string; entryId: string; campaignId: string; placement: string };
      result: null;
    };
  };
  events: { changed: null };
};

export const CAMPAIGNS_V1: CapabilityDefinition = {
  id: "campaigns@1",
  methods: ["list"],
  optionalMethods: ["rememberCheckout"],
  events: ["changed"],
};
