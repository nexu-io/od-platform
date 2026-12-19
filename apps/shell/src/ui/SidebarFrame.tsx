import appsLinks from "../../../../registry/apps-links.json" with { type: "json" };
import { appsPages, appsHref, localSidebar } from "../../../../registry/local-sidebar.ts";
import { useSyncExternalStore } from "react";
import { Sidebar } from "@opendesignai/sidebar";
import type { SidebarSettings } from "../../../../registry/sidebar.ts";
import { isLoadable } from "../products/catalog.ts";
import { readPreference } from "../storage/preference.ts";
import { sidebarTarget, showUpgrade } from "./sidebar-target.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { CampaignText, PricingEntry } from "./Campaigns.tsx";
import { MotionAccountPreferences } from "./MotionAccountPreferences.tsx";
import { ShellLink } from "./ShellLink.tsx";
import { SessionControls } from "./SessionControls.tsx";

function AccountMenu({ close }: { close: () => void }) {
  const { t } = useShellLanguage();
  const { models } = useShell();

  return (
    <>
      <ShellLink to="/settings/account" onNavigate={close}>
        {t("Account")}
      </ShellLink>
      <ShellLink to="/settings/subscription" onNavigate={close}>
        {t("Subscription & usage")}
      </ShellLink>
      <ShellLink to="/settings" onNavigate={close}>
        {t("Settings")}
      </ShellLink>
      {models.configured && (
        <ShellLink to="/settings/models" onNavigate={close}>
          {t("Models")}
        </ShellLink>
      )}
      <ShellLink to="/settings/help" onNavigate={close}>
        {t("Help")}
      </ShellLink>

      <MotionAccountPreferences onDone={close} />
      <SessionControls />
    </>
  );
}

function includes(base: string, path: string) {
  return path === base || path.startsWith(base + "/");
}

export default function SidebarFrame({ settings }: { settings: SidebarSettings }) {
  const {
    history,
    trackShell,
    products,
    session,
    storage,
    links,
    campaigns,
    navigation,
    openCampaignCheckout,
  } = useShell();
  const { locale, t } = useShellLanguage();
  const current = new URL(useSyncExternalStore(history.subscribe, history.href), location.origin);
  const { pathname } = current;
  const { account, appUserId, busy, loading, billing, billingInterval } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  const badge = useSyncExternalStore(campaigns.subscribe, campaigns.snapshot)["shell.pricingBadge"];
  const entries = Object.entries(settings.items).flatMap(([key, to]) => {
    if (products.some((product) => isLoadable(product) && includes(product.basePath, to)))
      return [[key, to] as const];
    const item = key as keyof typeof appsPages;
    const fallback = appsPages[item];
    if (settings.appsLinks && fallback && (fallback === to || localSidebar.items[item] === to))
      return [[key, appsHref(fallback)] as const];
    return [];
  });
  const items = Object.fromEntries(entries);
  const active = entries
    .filter(([, to]) => includes(to, pathname))
    .toSorted((a, b) => b[1].length - a[1].length)[0]?.[0] as
    | keyof SidebarSettings["items"]
    | undefined;
  const destinations: Record<string, string> = settings.appsLinks
    ? { ...appsLinks, ...links }
    : links;
  const external = Object.fromEntries(
    ["github", "feedback", "community", "nano", "wan"].flatMap((key) => {
      const url =
        destinations[key + locale.replace("-", "")] ??
        (key === "community" && locale === "zh-CN" ? undefined : destinations[key]);
      return url?.startsWith("https://") ? [[key, url]] : [];
    }),
  );
  const pricing = showUpgrade(billing.available ? billing.plan : undefined, billingInterval)
    ? links.pricing
    : undefined;
  const cta = badge?.copy["sidebar.cta"];
  const action =
    pricing &&
    (badge && !badge.preview && cta ? (
      <button
        type="button"
        onClick={() =>
          void openCampaignCheckout(
            {
              hookId: "header_pricing",
              entryId: crypto.randomUUID(),
              url: pricing,
              attribution: { campaignId: badge.campaignId, placement: badge.placement },
            },
            undefined,
            (href, remember) => {
              const url = new URL(href, location.origin);
              if (pricing.startsWith("/") && url.origin === location.origin)
                navigation.navigate(url.pathname + url.search + url.hash, {
                  onNavigated: remember,
                });
              else {
                window.open(href, "_blank", "noopener,noreferrer");
                remember();
              }
            },
          )
        }
      >
        {cta}
      </button>
    ) : (
      <PricingEntry pricing={pricing} badge={badge} />
    ));
  const signedIn = account.state === "signed-in";
  const perks = badge
    ? ["sidebar.first", "sidebar.second", "sidebar.third"].flatMap((key) => {
        const text = badge.copy[key];
        return text ? [<CampaignText key={key} view={badge} text={text} />] : [];
      })
    : [];
  return (
    <Sidebar
      key={JSON.stringify([account.state, appUserId, account.user?.id, account.workspace?.id])}
      locale={locale}
      Link={ShellLink}
      current={active}
      routeKey={current.href}
      home={items.explore ?? items.motionStudio ?? items.designStudio ?? "/"}
      resolve={(key, path, layout) => sidebarTarget(key, path, layout, current)}
      onSelect={({ key, trigger, nav_layout }) => {
        const element =
          key === "explore"
            ? "nav_explore"
            : ["image", "video", "audio", "threeD"].includes(key)
              ? "nav_media"
              : key === "mcp"
                ? "nav_mcp"
                : key.endsWith("Studio") ||
                    ["cinema", "shorts", "marketing", "explainer"].includes(key)
                  ? "nav_studio"
                  : "nav_menu";
        void trackShell({
          event: "ui_click",
          properties: {
            page_name: "studio",
            area: "creative_nav",
            element,
            nav_layout,
            nav_target: key.replace(/Studio$/u, "").toLowerCase(),
            interaction_method: trigger,
          },
        });
      }}
      items={items}
      links={external}
      preferences={{
        get(key) {
          const value = readPreference(storage, key);
          return value === null ? undefined : value === "1";
        },
        set(key, value) {
          void Promise.resolve()
            .then(() => storage.set(key, value ? "1" : "0"))
            .catch(() => console.warn("[od-shell] Could not save sidebar preference"));
        },
      }}
      tasks={settings.tasks ? null : undefined}
      taskHome={settings.tasks && settings.appsLinks && signedIn ? items.create : undefined}
      account={{
        menu: AccountMenu,
        name: signedIn ? account.user?.name || account.user?.email || t("Account") : undefined,
        busy,
        signIn:
          !signedIn && session.canSignIn && !loading ? () => session.requestSignIn() : undefined,
      }}
      offer={
        pricing
          ? {
              badge: cta && badge?.copy[badge.text ?? "pricing.badge"],
              perks,
              action,
            }
          : undefined
      }
    />
  );
}
