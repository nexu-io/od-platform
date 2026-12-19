import type { BillingSummary } from "@opendesignai/contracts";
import { useEffect, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { gameSubscription } from "../../../../registry/ogsd-game.ts";
import { gameCampaign } from "../billing/game-pricing.ts";
import copy from "../i18n/game-pricing.json" with { type: "json" };
import { formatShellMessage } from "../i18n/messages.ts";
import type { Shell } from "../shell.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

function Plan({ summary }: { summary: BillingSummary }) {
  const { t, locale } = useShellLanguage();
  const { plan, balance } = summary;
  if (!summary.available) return null;
  const amount = balance?.trim() ? Number(balance) : NaN;
  return (
    <>
      {plan && plan !== "unknown" && plan !== "cloud" && (
        <span>
          {plan === "free"
            ? t("Free plan")
            : t("{plan} plan", { plan: plan.charAt(0).toUpperCase() + plan.slice(1) })}
        </span>
      )}
      {Number.isFinite(amount) && (
        <span title={t("Available balance")}>
          {new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(amount)}
        </span>
      )}
    </>
  );
}

export function FixedGameBilling({
  gate,
  children,
}: {
  gate: NonNullable<Shell["gameSession"]>;
  children: ReactNode;
}) {
  const { session } = useShell();
  const ready = useSyncExternalStore(gate.subscribe, gate.snapshot) === "ready";
  const { account, billing, busy, loading, upgradeHandoff, dev } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  if (!ready || busy || loading || account.state !== "signed-in" || !billing.available) return null;
  return (
    <>
      <Plan summary={billing} />
      {!dev && upgradeHandoff && children}
    </>
  );
}

// @temporary game-year-end-pricing
function StandalonePricing({ summary }: { summary: BillingSummary }) {
  const { session, headerPricingLink } = useShell();
  const { account } = useSyncExternalStore(session.subscribe, session.snapshot);
  const { locale } = useShellLanguage();
  const messages = locale === "en" ? undefined : copy[locale];
  const [campaign, setCampaign] = useState(() => gameCampaign(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setCampaign(gameCampaign(Date.now())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const tier = summary.available
    ? summary.plan
        ?.replace(/[-_\s]*(annual|yearly|year|monthly|month)$/u, "")
        .replace(/^go[-_]/u, "")
    : undefined;
  const offer = campaign && tier !== "ultra";
  const label = formatShellMessage(
    messages,
    offer && account.state === "signed-in" ? "Upgrade" : "Pricing",
  );
  const aria = !offer
    ? label
    : tier === "max"
      ? formatShellMessage(messages, "Upgrade to Ultra") +
        " · " +
        formatShellMessage(messages, "Up to 60% Off")
      : formatShellMessage(messages, "{label} · Year-End up to 60% off", { label });
  const [entry, setEntry] = useState(() => crypto.randomUUID());
  const link = headerPricingLink(entry);
  if (!link) return null;
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 && event.button !== 1) return;
    const current = headerPricingLink(entry);
    if (!current) return event.preventDefault();
    event.currentTarget.href = current.href;
    const modified = event.ctrlKey || event.shiftKey || event.metaKey || event.altKey;
    const sameTab = !current.detached && event.button === 0 && !modified;
    if (sameTab) event.preventDefault();
    void current.open(event.detail === 0 ? "keyboard" : "pointer", sameTab);
    window.setTimeout(() => setEntry(crypto.randomUUID()), 0);
  }
  return (
    <a
      href={link.href}
      aria-label={aria}
      className={
        offer
          ? "od:inline-flex od:items-center od:gap-1 od:rounded-full od:bg-violet-700 od:py-1 od:pr-1 od:pl-2 od:text-xs od:font-semibold od:text-white"
          : undefined
      }
      onClick={follow}
      onAuxClick={follow}
      target={link.detached ? "_blank" : undefined}
      rel={link.detached ? "noopener noreferrer" : undefined}
    >
      {label}
      {offer && (
        <span
          lang="en"
          aria-hidden="true"
          className="od:rounded-full od:bg-lime-300 od:px-1.5 od:text-violet-950"
        >
          -60%
        </span>
      )}
    </a>
  );
}

export function GameBilling({
  game,
  pricing,
}: {
  game: NonNullable<Shell["billing"]["game"]>;
  pricing: string | undefined;
}) {
  const { t } = useShellLanguage();
  const { openCampaignCheckout, session, links } = useShell();
  const guestPricing = useSyncExternalStore(session.subscribe, game.guestPricing);
  const state = useSyncExternalStore(game.subscribe, game.snapshot);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<typeof state>();
  const enabled = (guestPricing || state.upgradeHandoffEnabled) && pricing === gameSubscription;
  async function open() {
    setOpening(true);
    setFailure(undefined);
    try {
      const result = await openCampaignCheckout({
        hookId: "header_pricing",
        url: gameSubscription,
      });
      if (!result.ok || !result.data.opened) setFailure(game.snapshot());
    } catch {
      setFailure(game.snapshot());
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      <Plan summary={state.billing} />
      {game.standalone && pricing === gameSubscription && links.gamePricing === "/pricing" && (
        <StandalonePricing summary={state.billing} />
      )}
      {enabled && (
        <button type="button" disabled={opening} onClick={() => void open()}>
          {opening ? t("Loading…") : "Pricing"}
        </button>
      )}
      {(failure === state || state.popupBlocked) && (
        <span role="alert">
          {t("Could not open billing.")}{" "}
          {enabled && state.popupBlocked && (
            <ShellLink to={gameSubscription} className="od:underline">
              {t("Manage subscription")}
            </ShellLink>
          )}
        </span>
      )}
    </>
  );
}
