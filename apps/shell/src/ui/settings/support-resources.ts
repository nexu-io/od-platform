import legacyClient from "../../../../../registry/legacy-client.json" with { type: "json" };

export const supportRepository = legacyClient.supportRepository;
export const supportResources = {
  documentation: { label: "Documentation", href: `${supportRepository}/tree/main/docs` },
  changelog: { label: "What's new", href: `${supportRepository}/releases` },
  feedback: { label: "Feedback", href: `${supportRepository}/issues/new/choose` },
} as const;
