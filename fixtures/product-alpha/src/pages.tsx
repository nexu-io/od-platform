import { useLeaveGuard } from "@opendesignai/shell-sdk/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Link,
  NavLink,
  Outlet,
  useBlocker,
  useLocation,
  useParams,
  useRouteError,
  type RouteObject,
} from "react-router";
import { FeatureProbe } from "./FeatureProbe.tsx";
import { BillingProbe } from "./BillingProbe.tsx";
import { useAlpha, useTitle } from "./context.ts";
import { SessionProbe } from "./SessionProbe.tsx";

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Layout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      { path: "explore", element: <Explore /> },
      { path: "explore/:item", element: <Item /> },
      { path: "editor/:projectId?", element: <Editor /> },
      { path: "*", element: <Missing /> },
    ],
  },
];

const link = "rounded px-2 py-1 text-sm hover:bg-black/5 aria-[current=page]:[font-weight:600]";

function Layout() {
  const { ctx, sdk } = useAlpha();
  const { search } = useLocation();
  // Portals go into a container inside the mount element, never into document.body
  // (contract §4, rule 5): there they keep alpha's scope and theme markers.
  const [portals, setPortals] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex flex-col gap-4 p-4" data-testid="alpha-layout">
      <nav
        aria-label="Alpha"
        className="flex gap-2 [border-bottom-width:1px] [border-bottom-style:solid] border-black/10 pb-2"
      >
        <NavLink end to="/" className={link}>
          Home
        </NavLink>
        <NavLink to="/explore" className={link}>
          Explore
        </NavLink>
        <NavLink to="/editor" className={link}>
          Editor
        </NavLink>
      </nav>
      {new URLSearchParams(search).has("lazyStyle") && (
        <button
          type="button"
          data-testid="alpha-lazy"
          onClick={async (event) => {
            const button = event.currentTarget;
            try {
              const { label } = await import("./lazy-style.ts");
              button.textContent = label;
            } catch {
              button.textContent = "Unavailable";
            }
          }}
        >
          Load style
        </button>
      )}
      {new URLSearchParams(search).has("eventPeer") && (
        <button
          type="button"
          data-testid="alpha-event-peer"
          onClick={() => void sdk.chrome.navigate({ to: "/beta?eventPeer" })}
        >
          Exchange events with Beta
        </button>
      )}
      {ctx.env.features.fixtureBanner && (
        <p data-testid="alpha-banner" className="rounded bg-amber-100 px-3 py-2 text-sm">
          fixtureBanner is on
        </p>
      )}
      {ctx.env.features.trackingProbe && <TrackingProbe />}
      {ctx.env.features.sessionProbe && <SessionProbe />}
      {ctx.env.features.billingProbe && <BillingProbe />}
      {new URLSearchParams(search).has("featureProbe") && <FeatureProbe />}
      <Outlet />
      <div ref={setPortals} data-testid="alpha-portals" />
      {portals &&
        createPortal(
          <div
            data-testid="alpha-portal"
            className="fixed right-4 bottom-4 rounded bg-black/80 px-3 py-1 text-xs text-white"
          >
            alpha portal
          </div>,
          portals,
        )}
    </div>
  );
}

function TrackingProbe() {
  const { sdk } = useAlpha();
  const [receipt, setReceipt] = useState("");
  const track = async (event: string, properties = {}) => {
    const result = await sdk.tracking.track({ event, properties });
    setReceipt(result.ok ? String(result.data.accepted) : result.error.code);
  };
  return (
    <div>
      <button
        type="button"
        onClick={() => void track("unhandled_error", { error_name: "TypeError" })}
      >
        Track allowed event
      </button>
      <button type="button" onClick={() => void track("session_start")}>
        Track event outside the cloud allowlist
      </button>
      <button type="button" onClick={() => void track("unhandled_error", { filename: "private" })}>
        Track unknown property
      </button>
      <output aria-label="Tracking receipt">{receipt}</output>
    </div>
  );
}

function useViewReport(route: string, projectId?: string) {
  const { sdk, ctx } = useAlpha();
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    const href = ctx.basePath + (pathname === "/" ? "" : pathname) + search + hash;
    const at = location.pathname + location.search + location.hash;
    if (at !== href && at !== ctx.basePath + pathname + search + hash) return;
    void sdk.reportView?.({ href: at, view: { route, params: projectId ? { projectId } : {} } });
    return () => {
      void sdk.reportView?.({ href: at, view: null });
    };
  }, [sdk, ctx.basePath, pathname, search, hash, route, projectId]);
}

function Home() {
  const { sdk, ctx } = useAlpha();
  const { search } = useLocation();
  useTitle("Alpha · Home");
  useViewReport("home");
  const [locale, setLocale] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void sdk.i18n.getLocale().then((result) => {
      if (live && result.ok) setLocale(result.data.locale);
    });
    const off = sdk.i18n.on("localeChanged", (value) => setLocale(value.locale));
    return () => {
      live = false;
      off();
    };
  }, [sdk]);
  return (
    <section className="flex flex-col gap-3">
      <h1 data-testid="alpha-title" className="text-2xl [font-weight:700]">
        Alpha home
      </h1>
      <p data-testid="alpha-plain">A paragraph with no classes.</p>
      <p data-testid="alpha-context">
        basePath {ctx.basePath} · mode {ctx.env.mode} · locale {ctx.locale} · i18n@1 {locale ?? "…"}
      </p>
      {new URLSearchParams(search).has("localeSwitch") && (
        <button type="button" onClick={() => void sdk.i18n.setLocale({ locale: "zh-CN" })}>
          Switch to Simplified Chinese
        </button>
      )}
      <span data-testid="alpha-accent" className="text-(--od-color-accent)">
        accent from the shell
      </span>
      <div className="flex gap-2">
        <button
          type="button"
          data-testid="alpha-open-beta"
          className="rounded bg-blue-600 px-3 py-1 text-white"
          onClick={() => void sdk.chrome.navigate({ to: "/beta/settings" })}
        >
          Open Beta settings
        </button>
      </div>
    </section>
  );
}

const ITEMS = ["comet", "nebula", "quasar"];

function Explore() {
  useTitle("Alpha · Explore");
  return (
    <section>
      <h1 className="text-xl [font-weight:600]">Alpha explore</h1>
      <ul className="mt-2 flex gap-3">
        {ITEMS.map((item) => (
          <li key={item}>
            <Link to={`/explore/${item}`} className="text-blue-700 underline">
              {item}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Item() {
  const { item = "" } = useParams();
  useTitle(`Alpha · ${item}`);
  return <h1 className="text-xl [font-weight:600]">Alpha item {item}</h1>;
}

/**
 * Unsaved work. While the draft differs from the saved text, alpha sets a `chrome@1` leave
 * guard (for leaving the product) and blocks navigation inside itself with its own router's
 * blocker, as Motion's editor does.
 */
function Editor() {
  const { sdk } = useAlpha();
  useTitle("Alpha · Editor");
  const { projectId } = useParams();
  useViewReport("editor", projectId);
  const [saved, setSaved] = useState("");
  const [draft, setDraft] = useState("");
  const [flushOnLeave, setFlushOnLeave] = useState(true);
  const dirty = draft !== saved;
  const lastRequest = useRef<string | undefined>(undefined);
  const confirmLeave = useLeaveGuard(dirty ? "Alpha has unsaved changes." : null, {
    async onLeave({ reason, requestId }) {
      console.log(`[alpha] leaveRequested ${reason}`);
      const previous = lastRequest.current;
      lastRequest.current = requestId;
      if (!flushOnLeave) throw new Error("Alpha kept its unsaved draft");
      if (previous !== undefined) {
        const result = await confirmLeave(previous);
        console.log(`[alpha] expired leave request ${result.ok ? "OK" : result.error.code}`);
      }
      setSaved(draft);
    },
  });

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  return (
    <section className="flex flex-col gap-3">
      <h1 className="text-xl [font-weight:600]">Alpha editor</h1>
      <input
        aria-label="Draft"
        className="rounded [border-width:1px] [border-style:solid] border-black/20 px-2 py-1"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={flushOnLeave}
          onChange={(event) => setFlushOnLeave(event.target.checked)}
        />
        Save when the shell asks to leave
      </label>
      <p data-testid="alpha-dirty">{dirty ? "unsaved · guarded" : "saved · unguarded"}</p>
      <button type="button" onClick={() => void sdk.i18n.setLocale({ locale: "zh-CN" })}>
        Switch editor language
      </button>
      {blocker.state === "blocked" && (
        <div
          role="dialog"
          aria-label="Discard changes?"
          className="rounded [border-width:1px] [border-style:solid] border-red-300 p-3"
        >
          <p>Discard changes?</p>
          <button type="button" className="mr-2 underline" onClick={() => blocker.reset()}>
            Stay
          </button>
          <button type="button" className="underline" onClick={() => blocker.proceed()}>
            Discard
          </button>
        </div>
      )}
    </section>
  );
}

function Missing() {
  useTitle("Alpha · Not found");
  const { pathname } = useLocation();
  useEffect(() => {
    // The browser tests check that alpha's router never sees a URL outside /alpha.
    console.log(`[alpha] no page for ${pathname}`);
  }, [pathname]);
  return <h1 className="text-xl [font-weight:600]">Alpha has no page here</h1>;
}

/** What alpha's router renders for a URL outside its basename, which the shell must prevent. */
function RouteError() {
  const error = useRouteError();
  const { pathname } = useLocation();
  useEffect(() => {
    console.log(
      `[alpha] router error at ${pathname}: ${String((error as { status?: unknown })?.status ?? error)}`,
    );
  }, [error, pathname]);
  return <h1 className="text-xl [font-weight:600]">Alpha cannot show this URL</h1>;
}
