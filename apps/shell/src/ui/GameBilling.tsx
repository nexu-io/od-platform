import type { BillingSummary } from "@opendesignai/contracts";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { gameSubscription } from "../../../../registry/ogsd-game.ts";
import type { Shell } from "../shell.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { PricingEntry } from "./Campaigns.tsx";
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

export function GameBilling({
  game,
  pricing,
}: {
  game: NonNullable<Shell["billing"]["game"]>;
  pricing: string | undefined;
}) {
  const { t } = useShellLanguage();
  const { openCampaignCheckout, session, studio } = useShell();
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
      {studio && pricing && <PricingEntry pricing={pricing} badge={undefined} />}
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
