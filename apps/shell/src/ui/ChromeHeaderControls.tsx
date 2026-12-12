import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import type { CampaignView } from "../campaigns/runtime.ts";
import { PricingEntry } from "./Campaigns.tsx";
import { useShell, useShellLanguage } from "./context.ts";
import { AccountPreferences } from "./AccountPreferences.tsx";
import { ChromeHeaderIcon } from "./chrome-header-icons.tsx";
import { SessionControls } from "./SessionControls.tsx";
import { supportResources } from "./settings/support-resources.ts";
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

export function ChromeHeaderControls({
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
  const [expanded, setExpanded] = useState(false);
  const closeMenu = () => panel.current?.hidePopover?.();
  const signedIn = account.state === "signed-in";
  const needsSignIn = account.state === "reauth-required";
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
    <div className="od-chrome-header-controls">
      {pricing && <PricingEntry pricing={pricing} badge={badge} compact />}
      <button
        type="button"
        className="od-chrome-account-trigger om-nav-item om-account-trigger"
        aria-label={t("Account menu")}
        title={t("Account menu")}
        aria-expanded={expanded}
        aria-controls={menu}
        data-reauth={needsSignIn || undefined}
        popoverTarget={menu}
      >
        <span
          className="od-chrome-avatar-frame om-avatar"
          data-round={signedIn || loading || undefined}
          aria-hidden="true"
        >
          {signedIn ? (
            <>
              {quota !== undefined && (
                <svg className="od-chrome-avatar-ring" viewBox="0 0 30 30" aria-hidden="true">
                  <path d={ring} pathLength="100" />
                  {quota > 0 && <path d={ring} pathLength="100" strokeDasharray={`${quota} 100`} />}
                </svg>
              )}
              <span className="od-chrome-avatar-face">{initial}</span>
            </>
          ) : loading ? (
            <span className="od-chrome-avatar-loading ui-skeleton om-avatar-skeleton" />
          ) : (
            <>
              <ChromeHeaderIcon
                icon="account"
                size={14}
                className="om-default-avatar-icon om-default-avatar-icon-outline"
              />
              <ChromeHeaderIcon
                icon="accountSolid"
                size={14}
                className="om-default-avatar-icon om-default-avatar-icon-solid"
              />
            </>
          )}
        </span>
      </button>
      <div
        ref={panel}
        id={menu}
        popover="auto"
        role="group"
        data-menu-panel
        className="od-chrome-account-panel om-account-menu om-selection-panel om-menu-panel hf-od-floating-surface"
        aria-label={t("Account menu")}
        onToggle={(event) => {
          if (event.target === event.currentTarget) setExpanded(event.newState === "open");
        }}
        onKeyDown={moveMenuFocus}
      >
        <ShellLink data-menu-row to="/settings/account" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <ChromeHeaderIcon icon="account" />
            <span className="od-chrome-account-identity">
              <strong>{userName}</strong>
              {planName && <small>{planName}</small>}
            </span>
          </span>
        </ShellLink>
        {(wallet !== null || quota !== undefined) && (
          <ShellLink
            data-menu-row
            className="od-chrome-account-balance"
            to="/settings/subscription"
            onNavigate={closeMenu}
          >
            <span className="od-chrome-balance-line">
              {t(quota === undefined ? "Available balance" : "Plan quota")}
              <span>
                {t("Remaining")} {quota === undefined ? wallet : `${quota}%`}
                <ChromeHeaderIcon icon="submenu" size={14} />
              </span>
            </span>
            {quota !== undefined && (
              <>
                <span
                  className="od-chrome-quota-meter"
                  aria-hidden="true"
                  style={{ "--od-quota": `${quota}%` } as CSSProperties}
                />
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
            <ChromeHeaderIcon icon="subscription" />
            {t("Subscription & usage")}
          </span>
        </ShellLink>
        <hr role="separator" />
        <ShellLink data-menu-row to="/settings" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <ChromeHeaderIcon icon="settings" />
            {t("Settings")}
          </span>
          <span className="om-menu-detail" aria-hidden="true">
            ⌘ ,
          </span>
        </ShellLink>
        <AccountPreferences onDone={closeMenu} />
        <hr role="separator" />
        <a data-menu-row href={supportResources.changelog.href} target="_blank" rel="noreferrer">
          <span className="om-menu-label">
            <ChromeHeaderIcon icon="changelog" />
            {t("What's new")}
          </span>
          <ChromeHeaderIcon icon="external" size={14} />
        </a>
        <a data-menu-row href={supportResources.feedback.href} target="_blank" rel="noreferrer">
          <span className="om-menu-label">
            <ChromeHeaderIcon icon="feedback" />
            {t("Feedback")}
          </span>
          <ChromeHeaderIcon icon="external" size={14} />
        </a>
        <ShellLink data-menu-row to="/settings/help" onNavigate={closeMenu}>
          <span className="om-menu-label">
            <ChromeHeaderIcon icon="help" />
            {t("Help")}
          </span>
        </ShellLink>
        {session.configured && (
          <>
            <hr role="separator" />
            <SessionControls compact />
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
