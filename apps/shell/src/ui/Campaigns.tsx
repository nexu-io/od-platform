import { useEffect, useId, useLayoutEffect, useRef, type MouseEvent } from "react";
import type { CampaignCta } from "../../../../registry/campaign-types.ts";
import type { CampaignView } from "../campaigns/runtime.ts";
import { useShell } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

function interaction(event: MouseEvent) {
  return event.detail === 0 ? "keyboard" : "pointer";
}

function viewText(view: CampaignView, text: string) {
  const deadline = Date.parse(view.countdownEndsAt ?? "");
  const unit = Object.values(view.copy).some((value) => value.includes("{seconds}")) ? 1 : 60;
  const remaining = Math.max(0, (deadline - view.now) / 1000 || 0);
  const seconds = Math.ceil(remaining / unit) * unit;
  const hours = Math.floor(seconds / 3600);
  const values = new Map([
    ["days", String(Math.floor(hours / 24))],
    ["hours", String(text.includes("{days}") ? hours % 24 : hours).padStart(2, "0")],
    ["minutes", String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")],
    ["seconds", String(seconds % 60).padStart(2, "0")],
  ]);
  return text.replaceAll(
    /\{(days|hours|minutes|seconds)\}/gu,
    (_, part: string) => values.get(part) ?? "",
  );
}

function CampaignText({ view, text }: { view: CampaignView; text: string }) {
  return viewText(view, text)
    .split(/\*\*([^*]+)\*\*/gu)
    .map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
}

function Countdown({ view }: { view: CampaignView }) {
  if (!view.countdownEndsAt) return null;
  const prefix = view.copy["countdown.prefix"];
  const template =
    view.copy["countdown.template"] ??
    (prefix?.includes("{") ? prefix : [prefix, "{hours}:{minutes}"].filter(Boolean).join(" "));
  return (
    <time
      className="od-campaign__countdown"
      role="timer"
      aria-live="off"
      dateTime={view.countdownEndsAt}
    >
      <CampaignText view={view} text={template} />
    </time>
  );
}

function useCampaignAction(view: CampaignView) {
  const { links, campaigns, openCampaignCheckout, navigation } = useShell();
  return (cta: CampaignCta, event: MouseEvent<HTMLButtonElement>, badge = false) => {
    const entryId = crypto.randomUUID();
    const hookId = badge ? "header_pricing" : campaigns.claim(view, interaction(event), entryId);
    if (cta.kind === "path") {
      navigation.navigate(cta.to);
      return;
    }
    const url = cta.kind === "console" ? links.billingConsole : undefined;
    if (cta.kind === "console" && !url) return;
    void openCampaignCheckout({
      hookId,
      entryId,
      ...(!view.preview && {
        attribution: { campaignId: view.campaignId, placement: view.placement },
      }),
      ...(url && { url }),
    });
  };
}

function CampaignAction({ view, text }: { view: CampaignView; text: string | undefined }) {
  const run = useCampaignAction(view);
  const { links } = useShell();
  const { cta } = view;
  if (
    !cta ||
    !text ||
    (cta.kind === "pricing" && !links.pricing) ||
    (cta.kind === "console" && !links.billingConsole) ||
    (cta.kind === "checkout" && !links.pricing && !links.billingConsole)
  )
    return null;
  return (
    <button className="od-campaign__cta" type="button" onClick={(event) => run(cta, event)}>
      <CampaignText view={view} text={text} />
    </button>
  );
}

export function CampaignBanner({ view }: { view: CampaignView }) {
  const { campaigns } = useShell();
  const title = view.copy["banner.title"] ?? "";
  useEffect(() => campaigns.shown(view), [campaigns, view]);
  return (
    <aside
      className="od-campaign-banner"
      aria-label={view.copy["banner.label"] ?? "Campaign banner"}
    >
      <p>
        <CampaignText view={view} text={title} />
      </p>
      <Countdown view={view} />
      <CampaignAction view={view} text={view.copy["banner.cta"]} />
      <button
        className="od-campaign__close"
        type="button"
        aria-label={view.copy["banner.close"] ?? "Close campaign banner"}
        onClick={(event) => campaigns.dismiss(view, interaction(event))}
      >
        ×
      </button>
    </aside>
  );
}

export function CampaignModal({ view }: { view: CampaignView }) {
  const { campaigns } = useShell();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => campaigns.shown(view), [campaigns, view]);
  const description = view.copy["modal.description"];
  return (
    <dialog
      ref={dialog}
      className="od-campaign-modal"
      data-od-dialog=""
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        campaigns.dismiss(view, "keyboard");
      }}
    >
      <button
        className="od-campaign__close"
        type="button"
        aria-label={view.copy["modal.close"] ?? "Close campaign dialog"}
        onClick={(event) => campaigns.dismiss(view, interaction(event))}
      >
        ×
      </button>
      {view.media?.map(({ kind, src }) =>
        kind === "image" ? (
          <img className="od-campaign__media" key={src} src={src} alt="" />
        ) : (
          <video
            className="od-campaign__media"
            key={src}
            src={src}
            controls
            muted
            playsInline
            aria-label={view.copy["modal.mediaLabel"] ?? "Campaign video"}
          />
        ),
      )}
      <div className="od-campaign-modal__body">
        <h2 id={titleId}>
          <CampaignText view={view} text={view.copy["modal.title"] ?? ""} />
        </h2>
        {description && (
          <p>
            <CampaignText view={view} text={description} />
          </p>
        )}
        <Countdown view={view} />
        <CampaignAction view={view} text={view.copy["modal.cta"]} />
      </div>
    </dialog>
  );
}

function PricingWithBadge({ view }: { view: CampaignView }) {
  const run = useCampaignAction(view);
  const label = view.copy[view.text ?? "pricing.badge"] ?? "";
  return (
    <button
      className="od-campaign-pricing"
      type="button"
      onClick={(event) => run({ kind: "pricing", medium: "header" }, event, true)}
    >
      Pricing{" "}
      <span className="od-campaign-pricing__badge">
        <CampaignText view={view} text={label} />
      </span>
    </button>
  );
}

export function PricingEntry({
  pricing,
  badge,
}: {
  pricing: string;
  badge: CampaignView | undefined;
}) {
  if (badge) return <PricingWithBadge view={badge} />;
  return pricing.startsWith("/") ? (
    <ShellLink to={pricing}>Pricing</ShellLink>
  ) : (
    <a href={pricing} target="_blank" rel="noopener noreferrer">
      Pricing
    </a>
  );
}
