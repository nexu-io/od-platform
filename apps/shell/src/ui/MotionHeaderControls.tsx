import { useId, useRef, useSyncExternalStore, type CSSProperties } from "react";
import type { CampaignView } from "../campaigns/runtime.ts";
import { PricingEntry } from "./Campaigns.tsx";
import { useShell, useShellLanguage } from "./context.ts";
import { SessionControls } from "./SessionControls.tsx";
import { ShellLink } from "./ShellLink.tsx";

const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

export function MotionHeaderControls({
  pricing,
  badge,
}: {
  pricing: string | undefined;
  badge: CampaignView | undefined;
}) {
  const { session } = useShell();
  const { t } = useShellLanguage();
  const { account, billing, loading } = useSyncExternalStore(session.subscribe, session.snapshot);
  const menu = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeMenu = () => panel.current?.hidePopover?.();
  const signedIn = account.state === "signed-in";
  const needsSignIn = account.state === "reauth-required";
  const userName = account.user?.name?.trim() || account.user?.email?.trim() || t("Account");
  const initial =
    segmenter?.segment(userName)[Symbol.iterator]().next().value?.segment ??
    Array.from(userName)[0];
  const balance = signedIn && billing.available ? billing.balance : null;
  const quota = signedIn && billing.available ? billing.quota?.remainingPercent : undefined;

  return (
    <div className="od-motion-header-controls">
      {pricing && <PricingEntry pricing={pricing} badge={badge} motion />}
      <button
        type="button"
        className="od-motion-account-trigger om-nav-item om-account-trigger"
        aria-label={t("Account")}
        data-reauth={needsSignIn || undefined}
        popoverTarget={menu}
      >
        <span
          className="od-motion-avatar-frame om-avatar"
          data-round={signedIn || loading || undefined}
          aria-hidden="true"
        >
          {signedIn ? (
            <span
              className="od-motion-avatar"
              style={{ "--od-quota": `${quota ?? 0}%` } as CSSProperties}
            >
              <span>{initial}</span>
            </span>
          ) : loading ? (
            <span className="od-motion-avatar-loading ui-skeleton om-avatar-skeleton" />
          ) : (
            <>
              <svg
                className="od-motion-account-icon"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M12 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm-1 10a7 7 0 0 0-7 7v1h16v-1a7 7 0 0 0-7-7Zm0 2h2a5 5 0 0 1 4.9 4H6.1a5 5 0 0 1 4.9-4Z" />
              </svg>
              <svg
                className="od-motion-account-icon od-motion-account-icon--solid"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M20 22H4v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6Zm-8-9a6 6 0 1 1 0-12 6 6 0 0 1 0 12Z" />
              </svg>
            </>
          )}
        </span>
      </button>
      <div ref={panel} id={menu} popover="auto" className="od-motion-account-panel">
        <ShellLink to="/settings/account" onNavigate={closeMenu}>
          {userName}
        </ShellLink>
        <ShellLink to="/settings/subscription" onNavigate={closeMenu}>
          {t("Subscription & usage")}
          {balance != null && <strong>{balance}</strong>}
        </ShellLink>
        <ShellLink to="/settings" onNavigate={closeMenu}>
          {t("Settings")}
        </ShellLink>
        {session.configured && <SessionControls />}
      </div>
    </div>
  );
}
