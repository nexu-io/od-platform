export type CampaignCta =
  | { kind: "pricing" | "console" | "checkout"; medium: string }
  | { kind: "path"; medium: string; to: string };

export type CampaignMedia = { kind: "image" | "video"; src: string };
export type CampaignSeen = { cookie?: string; domain?: string; handoffParam?: string };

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
