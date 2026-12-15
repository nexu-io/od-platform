import {
  hostErr,
  hostOk,
  type HostCapabilityProvider,
  type TrackEvent,
} from "@opendesignai/contracts";
import type { CampaignPlacement, CampaignSeen } from "../../../../registry/campaign-types.ts";
import { billingEvent } from "../billing/telemetry.ts";
import { billingUrl, productCampaignPricingUrl } from "../session/pricing.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { createCampaignFatigue } from "./fatigue.ts";
import { projectPlacement, selectPlacements, type CampaignAudience } from "./selection.ts";
import { CAMPAIGNS_ID, type createCampaignSource } from "./source.ts";

const shellSlots = [
  "shell.banner",
  "shell.modal",
  "shell.pricingBadge",
  "shell.accountOffer",
  "shell.upgradeOffer",
] as const;

type ShellSlot = (typeof shellSlots)[number];
type Interaction = "pointer" | "keyboard";

export type CampaignView = CampaignPlacement & {
  placement: ShellSlot;
  preview: boolean;
  now: number;
  seen?: CampaignSeen;
  variant?: string;
  text?: string;
};

type Views = Partial<Record<ShellSlot, CampaignView>>;

type Options = {
  mountBase?: string | undefined;
  source: ReturnType<typeof createCampaignSource>;
  storage: ShellStorage;
  previewEnabled: boolean;
  context(): CampaignAudience & { href: string; locale: string };
  subscribeContext(listener: () => void): (() => void)[];
  changed(): void;
  track(event: TrackEvent): void;
};

function hookId(view: CampaignView) {
  if (view.placement === "shell.pricingBadge") return "header_pricing";
  if (view.variant === "image_unlimited") return "bf_modal_image";
  if (view.variant === "annual_discount") return "bf_modal_discount";
  return "bf_banner";
}

export function campaignCountdownCopy(copy: CampaignPlacement["copy"]) {
  const prefix = copy["countdown.prefix"];
  return (
    copy["countdown.template"] ??
    (prefix?.includes("{") ? prefix : [prefix, "{hours}:{minutes}"].filter(Boolean).join(" "))
  );
}

const campaignTextKeys = {
  "shell.banner": ["banner.title", "banner.cta"],
  "shell.modal": ["modal.title", "modal.description", "modal.cta"],
};

function nextCountdownTick(view: CampaignView): number {
  if (!view.countdownEndsAt) return Infinity;
  const remaining = Date.parse(view.countdownEndsAt) - view.now;
  if (remaining <= 0) return Infinity;
  const copy = view.copy;
  const text =
    view.placement === "shell.pricingBadge"
      ? [copy[view.text ?? "pricing.badge"]]
      : view.placement === "shell.modal" || view.placement === "shell.banner"
        ? [campaignCountdownCopy(copy), ...campaignTextKeys[view.placement].map((key) => copy[key])]
        : [];
  if (!text.length) return Infinity;
  const unit = text.some((value) => value?.includes("{seconds}")) ? 1000 : 60_000;
  return remaining % unit || unit;
}

function nextLocalMidnight(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

function productPlacements(
  product: string | undefined,
  chosen: ReturnType<typeof selectPlacements>["chosen"],
  locale: string,
  now: number,
) {
  if (!product) return [];
  return [...chosen.values()]
    .filter(({ placement, campaign }) => campaign.copy && placement.startsWith(`${product}:`))
    .map((candidate) => projectPlacement(candidate, locale, now));
}

export function createCampaignRuntime(options: Options) {
  const { source } = options;
  const fatigue = createCampaignFatigue(options.storage, options.mountBase);
  const listeners = new Set<() => void>();
  const impressions = new Set<string>();
  const previewDismissed = new Set<string>();
  let views: Views = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let openModal: string | undefined;
  let previousConfig = "";
  let previousList = "";
  let active = false;

  function current() {
    const context = options.context();
    const configured = source.read();
    const requested = options.previewEnabled
      ? new URL(context.href, "https://shell.invalid").searchParams.get("od_campaign_preview")
      : null;
    const preview = requested && configured.some(({ id }) => id === requested) ? requested : null;
    return { context, configured, preview, now: source.now() };
  }

  function update() {
    clearTimeout(timer);
    if (!active || document.hidden) return;

    const state = current();
    const { context, configured, preview, now } = state;
    fatigue.acceptHandoffs(
      configured.flatMap(({ id, placements }) => {
        const seen = placements["shell.modal"]?.seen;
        return seen ? [{ id, seen }] : [];
      }),
    );
    const live = selectPlacements(configured, context, now);
    const { chosen } = preview ? selectPlacements(configured, context, now, preview) : live;
    const list = productPlacements(context.product, live.chosen, context.locale, now);
    const config = JSON.stringify(configured);
    const projected = JSON.stringify([context.locale, context.product, list]);
    const changed = config !== previousConfig || projected !== previousList;
    previousConfig = config;
    previousList = projected;

    const wallTime = new Date();
    const next: Views = {};
    let delay = Math.min(live.nextAt - now, nextLocalMidnight(wallTime));
    for (const placement of shellSlots) {
      const candidate = chosen.get(placement);
      if (!candidate?.campaign.copy || context.mode === "embedded") continue;
      const view: CampaignView = {
        ...projectPlacement(candidate, context.locale, now),
        placement,
        preview: Boolean(preview),
        now,
        ...(candidate.slot.seen && { seen: candidate.slot.seen }),
        ...(candidate.slot.variant && { variant: candidate.slot.variant }),
        ...(candidate.slot.text && { text: candidate.slot.text }),
      };
      const previewClosed = preview && previewDismissed.has(`${view.campaignId}:${placement}`);
      if (previewClosed) continue;
      if (
        placement === "shell.banner" &&
        (!view.copy["banner.title"] ||
          (!preview && fatigue.bannerDismissed(view.campaignId, wallTime)))
      )
        continue;
      if (
        placement === "shell.modal" &&
        (!view.copy["modal.title"] ||
          context.mode !== "web" ||
          (!preview &&
            openModal !== view.campaignId &&
            fatigue.modalSeen(view.campaignId, view.seen)))
      )
        continue;
      if (
        placement === "shell.pricingBadge" &&
        !Object.hasOwn(view.copy, view.text ?? "pricing.badge")
      )
        continue;
      next[placement] = view;
      delay = Math.min(delay, nextCountdownTick(view));
    }
    openModal = next["shell.modal"]?.campaignId;
    for (const placement of list) {
      const deadline = Date.parse(placement.countdownEndsAt ?? "");
      if (deadline > now) delay = Math.min(delay, deadline - now);
    }
    views = next;
    timer = setTimeout(update, Math.max(1, Math.ceil(delay)));
    if (changed) options.changed();
    for (const listener of listeners) listener();
  }

  function track(
    view: CampaignView,
    element: "banner" | "modal" | "close_banner" | "claim_offer",
    interaction?: Interaction,
    entryId?: string,
  ) {
    if (view.preview) return;
    const event = interaction ? "ui_click" : "surface_view";
    options.track(
      billingEvent(
        event,
        { page_name: "studio", area: "campaign_banner", element },
        {
          campaign_id: view.campaignId,
          hook_id: hookId(view),
          interaction_method: interaction,
          entry_id: entryId,
        },
      ),
    );
  }

  return {
    start() {
      active = true;
      let poll: ReturnType<typeof setTimeout> | undefined;
      const refresh = () => {
        clearTimeout(poll);
        if (document.hidden) return;
        void source.refresh();
        poll = setTimeout(refresh, Math.max(1, Math.ceil(source.refreshDelay())));
      };
      const onVisibility = () => {
        refresh();
        update();
      };
      const disposers = [source.subscribe(update), ...options.subscribeContext(update)];
      document.addEventListener("visibilitychange", onVisibility);
      onVisibility();
      return () => {
        active = false;
        clearTimeout(poll);
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", onVisibility);
        for (const stop of disposers) stop();
      };
    },
    provider(
      product: string,
      links: Readonly<Record<string, string>> = {},
      rememberCheckout?: HostCapabilityProvider["methods"][string],
    ): HostCapabilityProvider {
      return {
        id: CAMPAIGNS_ID,
        events: ["changed"],
        methods: {
          ...(rememberCheckout && { rememberCheckout }),
          list({ placement }) {
            if (placement !== undefined && (typeof placement !== "string" || !placement.trim()))
              return hostErr("INVALID_PARAMS", "placement must be a non-empty string");
            const { context, configured, now } = current();
            const { chosen } = selectPlacements(configured, { ...context, product }, now);
            const slots = productPlacements(product, chosen, context.locale, now).map((slot) => {
              const kind = slot.cta?.kind;
              const destination =
                kind === "console"
                  ? links.billingConsole
                  : kind === "pricing"
                    ? links.pricing
                    : undefined;
              const url = destination ? billingUrl(destination, location.origin) : undefined;
              if (!url) return slot;
              const href =
                kind === "pricing" ? productCampaignPricingUrl(url, context.locale) : url;
              return { ...slot, href: href.href };
            });
            return hostOk({
              serverTime: new Date(now).toISOString(),
              placements:
                placement === undefined
                  ? slots
                  : slots.filter((slot) => slot.placement === placement),
            });
          },
        },
      };
    },
    snapshot: () => views,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    shown(view: CampaignView) {
      if (view.preview) return;
      const key = `${view.campaignId}:${view.placement}`;
      if (impressions.has(key)) return;
      impressions.add(key);
      if (view.placement === "shell.modal") fatigue.markSeen(view.campaignId, view.seen);
      track(view, view.placement === "shell.modal" ? "modal" : "banner");
    },
    dismiss(view: CampaignView, method?: Interaction) {
      if (view.preview) previewDismissed.add(`${view.campaignId}:${view.placement}`);
      else if (view.placement === "shell.banner")
        fatigue.dismissBanner(view.campaignId, new Date());
      else fatigue.markSeen(view.campaignId, view.seen);
      if (view.placement === "shell.modal" && openModal === view.campaignId) openModal = undefined;
      if (method) track(view, "close_banner", method);
      update();
    },
    claim(view: CampaignView, method: Interaction, entryId: string) {
      track(view, "claim_offer", method, entryId);
      return hookId(view);
    },
  };
}
