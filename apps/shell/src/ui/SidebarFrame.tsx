import { studioMotion } from "../../../../registry/studio.ts";
import { studioDestinations } from "../../../../registry/studio-sidebar.ts";
import { StudioTasks } from "./StudioTasks.tsx";
import { useSyncExternalStore } from "react";
import { Sidebar } from "@opendesignai/sidebar";
import type { SidebarSettings } from "../../../../registry/sidebar.ts";
import { readPreference } from "../storage/preference.ts";
import { useBrowserPathname, useShell, useShellLanguage } from "./context.ts";
import { CampaignText, PricingEntry } from "./Campaigns.tsx";
import { MotionAccountPreferences } from "./MotionAccountPreferences.tsx";
import { ShellLink } from "./ShellLink.tsx";
import { SessionControls } from "./SessionControls.tsx";

function AccountMenu({ close }: { close: () => void }) {
  const { t } = useShellLanguage();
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
      <MotionAccountPreferences onDone={close} />
      <SessionControls />
    </>
  );
}

function includes(base: string, path: string) {
  return path === base || path.startsWith(base + "/");
}

export default function SidebarFrame({ settings }: { settings: SidebarSettings }) {
  const { studio, products, session, storage, links, campaigns, navigation, openCampaignCheckout } =
    useShell();
  const { locale, t } = useShellLanguage();
  const pathname = useBrowserPathname();
  const { account, busy, loading } = useSyncExternalStore(session.subscribe, session.snapshot);
  const badge = useSyncExternalStore(campaigns.subscribe, campaigns.snapshot)["shell.pricingBadge"];
  const entries = Object.entries(settings.items).filter(([key, to]) =>
    studio === studioMotion.studio
      ? studioDestinations[key as keyof typeof studioDestinations] === to
      : products.some((product) => includes(product.basePath, to)),
  );
  const items = Object.fromEntries(entries);
  const active = entries
    .filter(([, to]) => includes(to, pathname))
    .toSorted((a, b) => b[1].length - a[1].length)[0]?.[0] as
    | keyof SidebarSettings["items"]
    | undefined;
  const external = Object.fromEntries(
    ["github", "feedback", "community", "nano", "wan"].flatMap((key) => {
      const url = links[key + locale.replace("-", "")] ?? links[key];
      return url?.startsWith("https://") ? [[key, url]] : [];
    }),
  );
  const pricing = links.pricing;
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
      locale={locale}
      Link={ShellLink}
      current={active}
      home={studio ? "/" : (items.explore ?? "/")}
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
      tasks={
        settings.tasks && signedIn && studio === studioMotion.studio
          ? StudioTasks
          : settings.tasks && !signedIn
            ? null
            : undefined
      }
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
