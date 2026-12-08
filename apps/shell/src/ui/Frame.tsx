import { lazy, Suspense, useRef, useState, useSyncExternalStore } from "react";
import { Outlet } from "react-router";
import { displayName, navLinks } from "../products/catalog.ts";
import { useBrowserPathname, useShell, useShellLanguage } from "./context.ts";
import { SessionControls } from "./SessionControls.tsx";
import { CampaignBanner, CampaignModal, PricingEntry } from "./Campaigns.tsx";
import { Breadcrumb } from "./Breadcrumb.tsx";
import { ShellLink } from "./ShellLink.tsx";
import { MotionHeaderControls } from "./MotionHeaderControls.tsx";
import type { ProductHeaderContext } from "./product-header.ts";

const UpgradeDialog = lazy(async () => ({
  default: (await import("./UpgradeDialog.tsx")).UpgradeDialog,
}));

function BillingDialog() {
  const { billing } = useShell();
  const upgrade = useSyncExternalStore(billing.subscribe, billing.snapshot);
  return (
    upgrade && (
      <Suspense fallback={null}>
        <UpgradeDialog />
      </Suspense>
    )
  );
}

export function Frame() {
  const { products, links, navigation, session, campaigns } = useShell();
  const [header, setHeader] = useState<ProductHeaderContext["header"]>(null);
  const [productMain, setMain] = useState<ProductHeaderContext["main"]>(null);
  const [presentedOwner, setPresentedOwner] = useState<string | null>(null);
  const [scrollPositions] = useState(() => new Map<string, number>());
  const content = useRef<HTMLDivElement>(null);
  const views = useSyncExternalStore(campaigns.subscribe, campaigns.snapshot);
  const banner = views["shell.banner"];
  const modal = views["shell.modal"];
  const { locale, t } = useShellLanguage();
  const pathname = useBrowserPathname();
  const current = products.find((product) => includesPath(product.basePath, pathname));
  const leaving = useSyncExternalStore(navigation.subscribe, navigation.leaving);
  const availableHeader =
    header?.product === current?.name &&
    header?.product !== leaving &&
    header?.brand.isConnected &&
    header.actions.isConnected
      ? header
      : null;
  const presentedHeader = availableHeader?.owner === presentedOwner ? availableHeader : null;
  const integratedHeader = presentedHeader?.fallback ? null : presentedHeader;
  const presentedMain =
    productMain?.owner === presentedOwner &&
    productMain?.product === current?.name &&
    productMain?.product !== leaving &&
    productMain?.element.isConnected
      ? productMain.element
      : null;
  const pricing = links.pricing;
  const brand = (
    <ShellLink to="/" className="od-brand">
      OpenDesign
    </ShellLink>
  );
  const switcher = products.length > 1 && (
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
  );
  const actions = (
    <div className="od-frame__actions">
      <ShellLink to="/settings" current={includesPath("/settings", pathname)}>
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
  );
  const productHeader: ProductHeaderContext = {
    header: availableHeader,
    setHeader,
    main: productMain,
    setMain,
    setPresentedOwner,
    scrollPositions,
    brand:
      availableHeader?.variant === "account-menu" ? (
        switcher || null
      ) : (
        <div className="od-frame__brand">
          {brand}
          {switcher}
        </div>
      ),
    actions:
      availableHeader?.variant === "account-menu" ? (
        <MotionHeaderControls pricing={pricing} badge={views["shell.pricingBadge"]} />
      ) : (
        actions
      ),
  };
  return (
    <div className="od-frame">
      <a
        className="od-skip-link"
        href="#od-main-content"
        onClick={(event) => {
          const target = presentedMain ?? content.current;
          if (!target) return;
          event.preventDefault();
          if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
          target.focus();
        }}
      >
        {t("Skip to main content")}
      </a>
      {banner && <CampaignBanner view={banner} />}
      {!integratedHeader && (
        <header className="od-frame__header">
          {brand}
          {switcher}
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
          {actions}
        </header>
      )}
      {current && !integratedHeader && (
        <Breadcrumb
          product={current}
          locale={locale}
          section={currentLink(navLinks(current, locale), pathname)}
        />
      )}
      <div
        className="od-frame__main"
        id="od-main-content"
        role={presentedMain ? undefined : "main"}
        tabIndex={-1}
        ref={content}
      >
        <Outlet context={productHeader} />
      </div>
      <BillingDialog />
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
