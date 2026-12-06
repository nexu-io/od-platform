import { useSyncExternalStore } from "react";
import { Outlet } from "react-router";
import { displayName, navLinks } from "../products/catalog.ts";
import { useBrowserPathname, useShell, useShellLanguage } from "./context.ts";
import { SessionControls } from "./SessionControls.tsx";
import { CampaignBanner, CampaignModal, PricingEntry } from "./Campaigns.tsx";
import { Breadcrumb } from "./Breadcrumb.tsx";
import { ShellLink } from "./ShellLink.tsx";
import { UpgradeDialog } from "./UpgradeDialog.tsx";

export function Frame() {
  const { products, links, navigation, session, campaigns } = useShell();
  const views = useSyncExternalStore(campaigns.subscribe, campaigns.snapshot);
  const banner = views["shell.banner"];
  const modal = views["shell.modal"];
  const { locale, t } = useShellLanguage();
  const pathname = useBrowserPathname();
  const current = products.find((product) => includesPath(product.basePath, pathname));
  const pricing = links.pricing;
  return (
    <div className="od-frame">
      {banner && <CampaignBanner view={banner} />}
      <header className="od-frame__header">
        <ShellLink to="/" className="od-brand">
          OpenDesign
        </ShellLink>
        {products.length > 0 && (
          <select
            aria-label="Switch product"
            className="od-product-switch"
            value={current?.basePath ?? ""}
            onChange={(event) => navigation.navigate(event.currentTarget.value)}
          >
            <option value="" disabled>
              Switch product
            </option>
            {products.map((product) => (
              <option key={product.name} value={product.basePath}>
                {displayName(product, locale)}
              </option>
            ))}
          </select>
        )}
        <nav aria-label={t("Products")} className="od-product-nav">
          {products
            .filter((product) => product.manifest)
            .map((product) => {
              const items = navLinks(product, locale);
              const active = currentLink(items, pathname);
              return (
                <section key={product.name} className="od-nav">
                  <span>{displayName(product, locale)}</span>
                  {items.map((item) => (
                    <ShellLink
                      key={item.href}
                      to={item.href}
                      className="od-nav__link"
                      current={item === active}
                    >
                      {item.label}
                    </ShellLink>
                  ))}
                </section>
              );
            })}
        </nav>
        <div className="od-frame__actions">
          <ShellLink to="/settings" current={pathname === "/settings"}>
            {t("Settings")}
          </ShellLink>
          {pricing && <PricingEntry pricing={pricing} badge={views["shell.pricingBadge"]} />}
          {session.configured ? (
            <SessionControls />
          ) : (
            <button type="button" disabled data-od-status="degraded" title="Account is unavailable">
              Account
            </button>
          )}
        </div>
      </header>
      {current && (
        <Breadcrumb
          product={current}
          locale={locale}
          section={currentLink(navLinks(current, locale), pathname)}
        />
      )}
      <main className="od-frame__main od:p-5">
        <Outlet />
      </main>
      <UpgradeDialog />
      {modal && <CampaignModal key={modal.campaignId} view={modal} />}
    </div>
  );
}

function includesPath(base: string, pathname: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

function currentLink<T extends { href: string }>(items: T[], pathname: string): T | undefined {
  return items
    .filter(({ href }) => includesPath(href, pathname))
    .toSorted((a, b) => b.href.length - a.href.length)[0];
}
