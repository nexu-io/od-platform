import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import type { CampaignCta } from "../../../../registry/campaign-types.ts";
import { campaignCountdownCopy, type CampaignView } from "../campaigns/runtime.ts";
import { markStartup } from "../startup-timing.ts";
import { billingUrl, isPublicPricingPath } from "../session/pricing.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

function interaction(event: MouseEvent) {
  return event.detail === 0 ? "keyboard" : "pointer";
}

function viewText(view: CampaignView, text: string) {
  const deadline = Date.parse(view.countdownEndsAt ?? "");
  const unit = text.includes("{seconds}") ? 1 : 60;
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

export function CampaignText({ view, text }: { view: CampaignView; text: string }) {
  return viewText(view, text)
    .split(/\*\*([^*]+)\*\*/gu)
    .map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
}

function Countdown({ view }: { view: CampaignView }) {
  if (!view.countdownEndsAt) return null;
  return (
    <time
      className="od-campaign__countdown"
      role="timer"
      aria-live="off"
      dateTime={view.countdownEndsAt}
    >
      <CampaignText view={view} text={campaignCountdownCopy(view.copy)} />
    </time>
  );
}

function useCampaignAction(view: CampaignView) {
  const { links, campaigns, openCampaignCheckout, navigation } = useShell();
  return (cta: CampaignCta, event: MouseEvent<HTMLButtonElement>) => {
    const entryId = crypto.randomUUID();
    const hookId = campaigns.claim(view, interaction(event), entryId);
    const modal = view.placement === "shell.modal";
    if (cta.kind === "path") {
      navigation.navigate(
        cta.to,
        modal ? { onNavigated: () => campaigns.dismiss(view) } : undefined,
      );
      return;
    }
    const url = cta.kind === "console" ? links.billingConsole : undefined;
    if (cta.kind === "console" && !url) return;
    void openCampaignCheckout(
      {
        hookId,
        entryId,
        ...(!view.preview && {
          attribution: { campaignId: view.campaignId, placement: view.placement },
        }),
        ...(url && { url }),
      },
      modal && url ? new URL(location.href) : undefined,
    );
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
    markStartup("modal-open");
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

export function PricingEntry({
  pricing,
  badge,
  motion = false,
}: {
  pricing: string;
  badge: CampaignView | undefined;
  motion?: boolean;
}) {
  const {
    navigation,
    openCampaignCheckout,
    billing,
    campaignPricingLink,
    headerPricingLink,
    session,
    desktop,
  } = useShell();
  const { t } = useShellLanguage();
  const gradient = useId();
  const [entryId, setEntryId] = useState(() => crypto.randomUUID());
  const opening = useRef(false);
  useSyncExternalStore(session.subscribe, session.snapshot);
  const local = pricing.startsWith("/");
  const native = desktop?.hasMethod("window", "openExternal");
  const target = billingUrl(pricing, location.origin);
  const nativeExternal =
    native && target && (target.origin !== location.origin || isPublicPricingPath(target.pathname));
  const activeBadge = badge?.preview ? undefined : badge;
  const attributed = () => (activeBadge ? campaignPricingLink(pricing, activeBadge) : pricing);
  const attribute = ({ currentTarget }: { currentTarget: HTMLAnchorElement }) => {
    currentTarget.href = attributed();
  };
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const { button, metaKey, ctrlKey, shiftKey, altKey } = event;
    if (!activeBadge || (button !== 0 && button !== 1)) return;
    if (!nativeExternal && (button !== 0 || metaKey || ctrlKey || shiftKey || altKey)) return;
    event.preventDefault();
    if (nativeExternal) {
      if (opening.current) return;
      opening.current = true;
    }
    const result = openCampaignCheckout(
      {
        hookId: "header_pricing",
        url: pricing,
        attribution: { campaignId: activeBadge.campaignId, placement: activeBadge.placement },
      },
      undefined,
      (href, remember) => {
        if (local) {
          navigation.navigate(href.slice(location.origin.length), { onNavigated: remember });
          return;
        }
        window.open(href, "_blank", "noopener,noreferrer");
        remember();
      },
    );
    if (nativeExternal)
      void Promise.resolve(result).finally(() => {
        opening.current = false;
      });
  };
  const styling = {
    "aria-label": badge?.copy["pricing.label"],
    className:
      [badge && "od-campaign-pricing", motion && "od-motion-pricing"].filter(Boolean).join(" ") ||
      undefined,
  };
  const label = (
    <>
      {motion && (
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <defs>
            <linearGradient id={gradient}>
              <stop stopColor="var(--od-black-friday-flame)" />
              <stop offset="100%" stopColor="var(--od-black-friday-amber)" />
            </linearGradient>
          </defs>
          <path
            fill={`url(#${gradient})`}
            fillRule="evenodd"
            d="M3.5 5.25c0-.966.784-1.75 1.75-1.75h5.275c.597 0 1.169.237 1.591.659l7.725 7.725a2.25 2.25 0 0 1 0 3.182l-4.775 4.775a2.25 2.25 0 0 1-3.182 0L4.159 12.116a2.25 2.25 0 0 1-.659-1.591V5.25Zm4.5 4a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Z"
          />
        </svg>
      )}
      <span className={motion ? "od-motion-pricing__label" : undefined}>Pricing</span>
      {badge && (
        <span
          className="od-campaign-pricing__badge"
          aria-hidden={Boolean(styling["aria-label"]) || undefined}
        >
          <CampaignText view={badge} text={badge.copy[badge.text ?? "pricing.badge"] ?? ""} />
        </span>
      )}
      {motion && !badge && (
        <span className="od-motion-pricing__corner" aria-hidden="true">
          {t("Free credits")}
        </span>
      )}
    </>
  );
  if (billing.verifyCheckout)
    return (
      <button
        type="button"
        {...styling}
        onClick={() => void openCampaignCheckout({ hookId: "header_pricing", url: pricing })}
      >
        {label}
      </button>
    );
  const headerLink = (!activeBadge || motion) && headerPricingLink(entryId, activeBadge);
  if (headerLink) {
    const { detached } = headerLink;
    const open = (event: MouseEvent<HTMLAnchorElement>) => {
      const { button, altKey, ctrlKey, metaKey, shiftKey } = event;
      if (button !== 0 && button !== 1) return;
      const link = headerPricingLink(entryId, activeBadge);
      if (!link) return;
      const sameTab = !detached && button === 0 && !altKey && !ctrlKey && !metaKey && !shiftKey;
      if (sameTab || native) {
        event.preventDefault();
        if (opening.current) return;
        opening.current = true;
      }
      event.currentTarget.href = link.href;
      void link.open(interaction(event), sameTab).finally(() => {
        if (sameTab || native) opening.current = false;
      });
      window.setTimeout(() => setEntryId(crypto.randomUUID()), 0);
    };
    return (
      <a
        href={headerLink.href}
        {...styling}
        target={detached ? "_blank" : undefined}
        rel={detached ? "noopener noreferrer" : undefined}
        onClick={open}
        onAuxClick={open}
      >
        {label}
      </a>
    );
  }
  return local && !activeBadge ? (
    <ShellLink to={pricing} className={styling.className ?? ""}>
      {label}
    </ShellLink>
  ) : (
    <a
      href={attributed()}
      {...styling}
      target={local ? undefined : "_blank"}
      rel={local ? undefined : "noopener noreferrer"}
      onPointerDown={attribute}
      onKeyDown={attribute}
      onClick={onClick}
      onAuxClick={onClick}
    >
      {label}
    </a>
  );
}
