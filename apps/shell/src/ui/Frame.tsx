import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { lazy, Suspense, useRef, useState, useSyncExternalStore } from "react";
import { Outlet } from "react-router";
import { displayName, navLinks } from "../products/catalog.ts";
import { useBrowserPathname, useShell, useShellLanguage } from "./context.ts";
import { SessionControls } from "./SessionControls.tsx";
import { CampaignBanner, CampaignModal, PricingEntry } from "./Campaigns.tsx";
import { FixedGameBilling, GameBilling } from "./GameBilling.tsx";
import { Breadcrumb } from "./Breadcrumb.tsx";
import { ShellLink } from "./ShellLink.tsx";
import { UpgradeDialog } from "./UpgradeDialog.tsx";
import { MotionHeaderControls } from "./MotionHeaderControls.tsx";
import type { ProductHeaderContext } from "./product-header.ts";

const SidebarFrame = lazy(() => import("./SidebarFrame.tsx"));
export function Frame() {
  const { sidebar, products, links, navigation, session, campaigns, billing, gameSession } =
    useShell();
  const [header, setHeader] = useState<ProductHeaderContext["header"]>(null);
  const [productMain, setMain] = useState<ProductHeaderContext["main"]>(null);
  const [presentedOwner, setPresentedOwner] = useState<string | null>(null);
  const [scrollPositions] = useState(() => new Map<string, number>());
  const [presentedEntries] = useState(() => new Set<string>());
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
  const side = current && sidebar?.frames.includes(current.name) ? sidebar : undefined;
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
  const fixedGame = current?.name === GAME_PRODUCT && gameSession;
  const accountMenu = !billing.game && !fixedGame && availableHeader?.variant === "account-menu";
  const pricingEntry = pricing && (
    <PricingEntry pricing={pricing} badge={views["shell.pricingBadge"]} />
  );
  const actions = (
    <div className="od-frame__actions">
      <ShellLink to="/settings" current={includesPath("/settings", pathname)}>
        {t("Settings")}
      </ShellLink>
      {billing.game ? (
        <GameBilling game={billing.game} pricing={pricing} />
      ) : fixedGame ? (
        <FixedGameBilling gate={fixedGame}>{pricingEntry}</FixedGameBilling>
      ) : (
        pricingEntry
      )}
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
    presentedEntries,
    brand: side ? null : accountMenu ? (
      switcher || null
    ) : (
      <div className="od-frame__brand">
        {brand}
        {switcher}
      </div>
    ),
    actions: side ? null : accountMenu ? (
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
      {side && (
        <Suspense fallback={null}>
          <SidebarFrame settings={side} />
        </Suspense>
      )}
      {!side && !integratedHeader && (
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
      {!side && current && !integratedHeader && (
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
