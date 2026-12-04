/**
 * B2a's stand-in for the shell frame: a header with each product's `od.app.nav` entries. B2c
 * replaces it with the minimal frame (navigation, settings, 404).
 */
import { Outlet } from "react-router";
import { displayName, navLinks } from "../products/catalog.ts";
import { useBrowserPathname, useShell } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

export function Frame() {
  const { products, locale } = useShell();
  const pathname = useBrowserPathname();
  return (
    <div className="od-frame">
      <header className="od-frame__header od:flex od:flex-wrap od:items-center od:gap-6 od:border-b od:border-black/10 od:px-5 od:py-3">
        <ShellLink to="/" className="od:font-semibold">
          OpenDesign
        </ShellLink>
        <nav aria-label="Products" className="od:flex od:flex-wrap od:gap-5">
          {products
            .filter((product) => product.manifest)
            .map((product) => {
              const links = navLinks(product, locale);
              const current = currentLink(
                links.map((link) => link.href),
                pathname,
              );
              return (
                <section key={product.name} className="od-nav od:flex od:items-baseline od:gap-3">
                  <span className="od:text-sm od:text-(--od-color-muted)">
                    {displayName(product, locale)}
                  </span>
                  {links.map((link) => (
                    <ShellLink
                      key={link.href}
                      to={link.href}
                      className="od-nav__link od:text-sm"
                      current={link.href === current}
                    >
                      {link.label}
                    </ShellLink>
                  ))}
                </section>
              );
            })}
        </nav>
      </header>
      <main className="od-frame__main od:p-5">
        <Outlet />
      </main>
    </div>
  );
}

/** The entry with the longest href that contains the path. */
function currentLink(hrefs: string[], pathname: string): string | undefined {
  return hrefs
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .toSorted((a, b) => b.length - a.length)[0];
}
