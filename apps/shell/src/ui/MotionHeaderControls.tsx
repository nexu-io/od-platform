import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { CampaignView } from "../campaigns/runtime.ts";
import { sessionUnavailableMessage } from "../session/session.ts";
import { PricingEntry } from "./Campaigns.tsx";
import { useShell, useShellLanguage } from "./context.ts";
import { MotionAccountPreferences } from "./MotionAccountPreferences.tsx";
import { MotionHeaderIcon } from "./motion-header-icons.tsx";
import { SessionControls } from "./SessionControls.tsx";
import { motionResources } from "./settings/motion-resources.ts";
import { ShellLink } from "./ShellLink.tsx";

const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;
const ring = "M15 1.5 A13.5 13.5 0 1 1 14.99 1.5";

function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget } = event;
  if (
    !["ArrowUp", "ArrowDown", "Home", "End"].includes(key) ||
    event.target instanceof HTMLSelectElement
  )
    return;
  const focused = event.target instanceof Element ? event.target.closest("[popover]") : null;
  const menu = focused ?? currentTarget;
  const items = [...menu.querySelectorAll<HTMLElement>("[data-menu-row]:not(:disabled)")].filter(
    (item) => item.closest("[popover]") === menu,
  );
  if (!items.length) return;
  event.preventDefault();
  const active = items.indexOf(document.activeElement as HTMLElement);
  const offset = key === "ArrowUp" ? -1 : 1;
  const next =
    key === "Home" || (active < 0 && offset > 0)
      ? 0
      : key === "End" || active < 0
        ? items.length - 1
        : (active + offset + items.length) % items.length;
  items[next]?.focus();
}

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
  const degraded = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const closeMenu = () => panel.current?.hidePopover?.();
  const signedIn = account.state === "signed-in";
  const needsSignIn = account.state === "reauth-required";
  const unavailable =
    session.configured && !loading && account.state === "unavailable"
      ? t(sessionUnavailableMessage)
      : undefined;
  const userName = account.user?.name?.trim() || account.user?.email?.trim() || t("Account");
  const initial =
    segmenter?.segment(userName)[Symbol.iterator]().next().value?.segment ??
    Array.from(userName)[0];
  const hasBilling = signedIn && billing.available;
  const balance = hasBilling ? billing.balance : null;
  const remaining = hasBilling ? billing.quota?.remainingPercent : undefined;
  const quota =
    remaining === undefined ? undefined : Math.round(Math.max(0, Math.min(100, remaining)));
  const plan =
    hasBilling && billing.plan !== "unknown" && billing.plan !== "cloud" ? billing.plan : "";
  const planName =
    plan === "free"
      ? t("Free plan")
      : plan && t("{plan} plan", { plan: plan.charAt(0).toUpperCase() + plan.slice(1) });
  const wallet = balance == null ? null : formatBalance(balance);

  return (
    <div className="od-motion-header-controls">
      {pricing && <PricingEntry pricing={pricing} badge={badge} motion />}
      <button
        type="button"
        className="od-motion-account-trigger om-nav-item om-account-trigger"
        aria-label={t("Account menu")}
        title={unavailable ?? t("Account menu")}
        aria-expanded={expanded}
        aria-controls={menu}
        aria-describedby={unavailable && degraded}
        data-reauth={needsSignIn || undefined}
        data-od-status={unavailable && "degraded"}
        popoverTarget={menu}
      >
        <span
          className="od-motion-avatar-frame om-avatar"
          data-round={signedIn || loading || undefined}
          aria-hidden="true"
        >
          {signedIn ? (
            <>
              {quota !== undefined && (
                <svg className="od-motion-avatar-ring" viewBox="0 0 30 30" aria-hidden="true">
                  <path d={ring} pathLength="100" />
                  {quota > 0 && <path d={ring} pathLength="100" strokeDasharray={`${quota} 100`} />}
                </svg>
              )}
              <span className="od-motion-avatar-face">{initial}</span>
            </>
          ) : loading ? (
            <span className="od-motion-avatar-loading ui-skeleton om-avatar-skeleton" />
          ) : (
            <>
              <MotionHeaderIcon
                icon="account"
                size={14}
                className="om-default-avatar-icon om-default-avatar-icon-outline"
              />
              <MotionHeaderIcon
                icon="accountSolid"
                size={14}
                className="om-default-avatar-icon om-default-avatar-icon-solid"
              />
            </>
          )}
        </span>
      </button>
      {unavailable && (
        <span id={degraded} hidden>
          {unavailable}
        </span>
      )}
      <div
        ref={panel}
        id={menu}
        popover="auto"
        role="group"
        data-menu-panel
        className="od-motion-account-panel om-account-menu om-selection-panel om-menu-panel hf-od-floating-surface"
        aria-label={t("Account menu")}
        onToggle={(event) => {
          if (event.target === event.currentTarget) setExpanded(event.newState === "open");
        }}
        onKeyDown={moveMenuFocus}
      >
        <ShellLink data-menu-row to="/settings/account" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <MotionHeaderIcon icon="account" />
            <span className="od-motion-account-identity">
              <strong>{userName}</strong>
              {planName && <small>{planName}</small>}
            </span>
          </span>
        </ShellLink>
        {(wallet !== null || quota !== undefined) && (
          <ShellLink
            data-menu-row
            className="od-motion-account-balance"
            to="/settings/subscription"
            onNavigate={closeMenu}
          >
            <span className="od-motion-balance-line">
              {t(quota === undefined ? "Available balance" : "Plan quota")}
              <span>
                {t("Remaining")} {quota === undefined ? wallet : `${quota}%`}
                <MotionHeaderIcon icon="submenu" size={14} />
              </span>
            </span>
            {quota !== undefined && (
              <>
                <svg className="od-motion-quota-meter" aria-hidden="true" width="100%" height="4">
                  <rect width={`${quota}%`} height="4" rx="2" />
                </svg>
                {wallet && (
                  <small>
                    {t("Available balance")} {wallet}
                  </small>
                )}
              </>
            )}
          </ShellLink>
        )}
        <hr role="separator" />
        <ShellLink data-menu-row to="/settings/subscription" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <MotionHeaderIcon icon="subscription" />
            {t("Subscription & usage")}
          </span>
        </ShellLink>
        <hr role="separator" />
        <ShellLink data-menu-row to="/settings" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <MotionHeaderIcon icon="settings" />
            {t("Settings")}
          </span>
          <span className="om-menu-detail" aria-hidden="true">
            ⌘ ,
          </span>
        </ShellLink>
        <MotionAccountPreferences onDone={closeMenu} />
        <hr role="separator" />
        <a data-menu-row href={motionResources.changelog.href} target="_blank" rel="noreferrer">
          <span className="om-menu-label">
            <MotionHeaderIcon icon="changelog" />
            {t("What's new")}
          </span>
          <MotionHeaderIcon icon="external" size={14} />
        </a>
        <a data-menu-row href={motionResources.feedback.href} target="_blank" rel="noreferrer">
          <span className="om-menu-label">
            <MotionHeaderIcon icon="feedback" />
            {t("Feedback")}
          </span>
          <MotionHeaderIcon icon="external" size={14} />
        </a>
        <ShellLink data-menu-row to="/settings/help" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <MotionHeaderIcon icon="help" />
            {t("Help")}
          </span>
        </ShellLink>
        {session.configured && (
          <>
            <hr role="separator" />
            <SessionControls motion />
          </>
        )}
      </div>
    </div>
  );
}

function formatBalance(balance: string) {
  const amount = Number(balance);
  return `$${balance.trim() && Number.isFinite(amount) ? amount.toFixed(2) : balance}`;
}
