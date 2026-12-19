import { MOTION_PRODUCT } from "../../../../registry/motion-delivery.ts";
import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { gameLoginUrl, type createGameSession } from "../session/game-oidc.ts";
import { Navigate, useOutletContext } from "react-router";
import { createPortal } from "react-dom";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { displayName, type ShellProduct } from "../products/catalog.ts";
import { loadProductModule, type ProductLoad } from "../products/load.ts";
import { markStartup } from "../startup-timing.ts";
import { watchLazyStyles } from "../products/lazy-styles.ts";
import { startMount } from "../products/mount-session.ts";
import { within, studioGame } from "../../../../registry/studio.ts";
import type { ProductModule } from "@opendesignai/contracts";
import { useBrowserPathname, useShell, useShellLanguage } from "./context.ts";
import { DevNegotiationPanel } from "./DevNegotiationPanel.tsx";
import { connectProductHeader, type ProductHeaderContext } from "./product-header.ts";
import { restoreProductScroll } from "./product-scroll.ts";
import { finishProductStartup, hasInjectedStartup } from "./product-startup.ts";

const PRODUCT_IMPORT_TIMEOUT_MS = 30_000;

/** The route of one product, `/<name>/*`: loads its module and mounts it, or shows why not. */
export function ProductRoute({ product }: { product: ShellProduct }) {
  const { navigation, history, productLoadFailed, retryProductLoad, gameSession } = useShell();
  const frame = useOutletContext<ProductHeaderContext | null>();
  const warmRestore = Boolean(frame?.presentedEntries.has(`${product.name}:${history.entryId()}`));
  const leaving = useSyncExternalStore(navigation.subscribe, navigation.leaving);
  const load = useProductLoad(product, productLoadFailed);
  useEffect(() => () => navigation.left(product.name), [navigation, product.name]);
  if (leaving === product.name) return <section className="od-product-host" aria-busy="true" />;
  if (!load) {
    return usesProductStartup(product) ? (
      <ProductStartup product={product.name} warmRestore={warmRestore} />
    ) : (
      <ProductNotice product={product} title="Loading…" />
    );
  }
  if (load.status === "failed") {
    const notice = (
      <ProductNotice
        product={product}
        title="This product cannot be opened here."
        detail={
          product.source?.version
            ? `Motion release ${product.source.version.slice(0, 12)} · ${load.detail}`
            : load.detail
        }
        retry={product.source?.kind === "remote" ? retryProductLoad : undefined}
        reason={load.reason}
      />
    );
    if (import.meta.env.VITE_OD_DEV_RUNTIME === "1" && load.reason === "refused") {
      return (
        <>
          {notice}
          <DevNegotiationPanel product={product} />
        </>
      );
    }
    return notice;
  }
  const host = (
    <ProductHost
      key={product.name}
      product={product}
      module={load.module}
      warmRestore={warmRestore}
    />
  );
  return gameSession && product.name === GAME_PRODUCT ? (
    <GameSessionGate session={gameSession}>{host}</GameSessionGate>
  ) : (
    host
  );
}

function GameSessionGate({
  session,
  children,
}: {
  session: ReturnType<typeof createGameSession>;
  children: React.ReactNode;
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const { t } = useShellLanguage();
  if (state === "ready") return children;
  if (state === "checking") return <ProductStartup product={GAME_PRODUCT} />;
  const returnTo = location.pathname + location.search + location.hash;
  return (
    <section className="od-notice od:mx-auto od:max-w-xl od:py-16 od:text-center">
      {state === "login" ? (
        <a className="od:underline" href={gameLoginUrl(returnTo)}>
          {t("Sign in with OpenDesign")}
        </a>
      ) : (
        <button type="button" onClick={() => location.reload()}>
          {t("Reload this page")}
        </button>
      )}
    </section>
  );
}

function useProductLoad(product: ShellProduct, onFailure?: () => void): ProductLoad | null {
  const [load, setLoad] = useState<{ product: string; result: ProductLoad } | null>(null);
  useEffect(() => {
    let live = true;
    const importDeadline =
      usesProductStartup(product) || product.source?.kind === "remote"
        ? window.setTimeout(() => {
            complete({
              status: "failed",
              reason: "import",
              detail: "The product module did not finish downloading.",
            });
          }, PRODUCT_IMPORT_TIMEOUT_MS)
        : undefined;
    function complete(result: ProductLoad) {
      if (!live) return;
      live = false;
      clearTimeout(importDeadline);
      if (product.source?.kind === "remote" && result.status === "failed") onFailure?.();
      setLoad({ product: product.name, result });
    }
    void loadProductModule(product).then(complete);
    return () => {
      live = false;
      clearTimeout(importDeadline);
    };
  }, [product, onFailure]);
  return load?.product === product.name ? load.result : null;
}

function ProductHost({
  product,
  module,
  warmRestore: restoring,
}: {
  product: ShellProduct;
  module: ProductModule;
  warmRestore: boolean;
}) {
  const shell = useShell();
  const frame = useOutletContext<ProductHeaderContext | null>();
  const setHeader = frame?.setHeader;
  const setMain = frame?.setMain;
  const setPresentedOwner = frame?.setPresentedOwner;
  const scrollPositions = frame?.scrollPositions;
  const presentedEntries = frame?.presentedEntries;
  const owner = useId();
  const header = frame?.header?.owner === owner ? frame.header : null;
  const mountedMain = frame?.main?.owner === owner ? frame.main.element : undefined;
  const container = useRef<HTMLDivElement>(null);
  const [styleFailed, setStyleFailed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [presented, setPresented] = useState(false);
  const hasPresented = useRef(false);
  const [startup] = useState(() => usesProductStartup(product));
  const [warmRestore] = useState(restoring);
  const siteSidebar = shell.sidebar?.frames.includes(product.name) === true;
  const requireHeader = !siteSidebar && providesHeader(product);
  const activeRoute = within(useBrowserPathname(), product.basePath);
  useLayoutEffect(() => {
    hasPresented.current = presented;
    if (presented) markStartup("product-visible-commit");
  }, [presented]);
  useLayoutEffect(() => {
    if (!ready || presented) return;
    let frameId = 0;
    let active = true;
    let fontTimeout: number | undefined;
    function schedulePresentation() {
      if (!active || frameId) return;
      if (fontTimeout !== undefined) markStartup("font-wait-end");
      clearTimeout(fontTimeout);
      frameId = requestAnimationFrame(() => {
        // Let the product's responsive layout measure the populated slots before the first visible frame.
        frameId = requestAnimationFrame(() => {
          finishProductStartup(product.name, mountedMain, () => {
            if (!active) return false;
            setPresentedOwner?.(owner);
            setPresented(true);
            return true;
          });
        });
      });
    }
    const font = '12px "Albert Sans"';
    if (!warmRestore && document.fonts?.check(font) === false) {
      markStartup("font-wait-start");
      fontTimeout = window.setTimeout(schedulePresentation, 1200);
      void document.fonts.load(font).then(schedulePresentation, schedulePresentation);
    } else {
      schedulePresentation();
    }
    return () => {
      active = false;
      clearTimeout(fontTimeout);
      cancelAnimationFrame(frameId);
    };
  }, [header, mountedMain, owner, presented, product.name, ready, setPresentedOwner, warmRestore]);
  useEffect(() => {
    const element = container.current;
    if (!element || !activeRoute || failure !== null) return;
    const releaseStyles = watchLazyStyles(product, () => {
      setStyleFailed(true);
      setFailure("");
    });
    if (!releaseStyles) return;
    const name = product.name;
    let headerTimeout: number | undefined;
    const markReady = () => {
      markStartup("header-ready");
      clearTimeout(headerTimeout);
      if (startup) setReady(true);
      else setPresentedOwner?.(owner);
    };
    const lifetime = new AbortController();
    const active = () => !lifetime.signal.aborted;
    const productProbe = shell.viewProbe?.product(name, active);
    let probeObserver: MutationObserver | undefined;
    const bridge = createProductBridge(name, [
      ...shell.providersFor(name, active, lifetime.signal),
      ...(productProbe ? [productProbe.provider] : []),
    ]);
    let finish = () => {};
    const disposed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let scrollTarget: HTMLElement | null = null;
    const scrollKey = () => `${name}:${shell.history.entryKey()}`;
    const entryKey = scrollKey();
    let restoreTop = scrollPositions?.get(entryKey) ?? 0;
    let stopRestoring: (() => void) | undefined;
    const disconnectScroll = restoreTop
      ? shell.history.subscribe(() => {
          if (scrollKey() === entryKey) return;
          restoreTop = 0;
          stopRestoring?.();
        })
      : undefined;
    const unregister = shell.sessions.register(name, {
      emit: bridge.emit,
      disposed,
      captureScroll() {
        if (!active()) return;
        if (hasPresented.current) presentedEntries?.add(`${name}:${shell.history.entryId()}`);
        if (!scrollPositions || !scrollTarget) return;
        const key = scrollKey();
        if (scrollTarget.scrollTop > 0) scrollPositions.set(key, scrollTarget.scrollTop);
        else scrollPositions.delete(key);
      },
    });
    let disconnectHeader: (() => void) | undefined;
    markStartup("mount-start");
    const preview =
      name === MOTION_PRODUCT && shell.mount ? shell.session.bindPreview?.() : undefined;
    const recheck = shell.session.bindRecheck?.();
    const session = startMount(element, {
      product: name,
      module,
      bridge,
      boundMount: startup,
      siteSidebar,
      context: {
        ...preview?.context,
        ...recheck?.context,
        bridge: bridge.bridge,
        basePath: product.basePath,
        ...(shell.studio === GAME_PRODUCT && { apiPrefix: studioGame.serviceBase }),
        locale: shell.locale,
        env: {
          mode: shell.desktop ? "desktop" : "web",
          features: { ...product.features },
          ...(name === MOTION_PRODUCT && { serviceBase: shell.mount?.serviceBase ?? "" }),
        },
      },
      onMounted() {
        markStartup("mount-end");
        if (productProbe) {
          const present = () => {
            if (element.hasAttribute("data-od-preparing")) return;
            productProbe.present();
            probeObserver?.disconnect();
          };
          probeObserver = new MutationObserver(present);
          probeObserver.observe(element, {
            attributes: true,
            attributeFilter: ["data-od-preparing"],
          });
          present();
        }
        if (!setHeader) {
          markReady();
          return;
        }
        if (startup) {
          headerTimeout = window.setTimeout(markReady, 5000);
        }
        disconnectHeader = connectProductHeader(session.element, name, owner, setHeader, {
          requireHeader,
          onReady: markReady,
          onMainChange(main) {
            setMain?.((current) => {
              if (main) return { element: main, owner, product: name };
              return current?.owner === owner ? null : current;
            });
            if (scrollTarget === main) return;
            stopRestoring?.();
            scrollTarget = main;
            if (!main || !restoreTop) return;
            stopRestoring = restoreProductScroll(main, restoreTop, () => {
              restoreTop = 0;
            });
          },
        });
      },
      onError(error) {
        preview?.dispose();
        recheck?.dispose();
        setFailure(error instanceof Error ? error.message : String(error));
      },
    });
    return () => {
      lifetime.abort();
      clearTimeout(headerTimeout);
      releaseStyles();
      disconnectHeader?.();
      disconnectScroll?.();
      stopRestoring?.();
      preview?.dispose();
      recheck?.dispose();
      probeObserver?.disconnect();
      productProbe?.dispose();
      shell.guards.clear(name);
      shell.projects.clear(name);
      void session.dispose().finally(() => {
        shell.resetTitle(name);
        unregister();
        finish();
      });
    };
  }, [
    shell,
    product,
    module,
    owner,
    setHeader,
    setMain,
    setPresentedOwner,
    scrollPositions,
    presentedEntries,
    startup,
    siteSidebar,
    requireHeader,
    activeRoute,
    failure,
  ]);
  const preparing = startup && !presented && failure === null;
  return (
    <>
      <div
        ref={container}
        className="od-product-host"
        data-od-preparing={preparing ? "" : undefined}
        hidden={failure !== null}
      />
      {preparing && <ProductStartup product={product.name} warmRestore={warmRestore} />}
      {header && !header.fallback && frame && createPortal(frame.brand, header.brand)}
      {header && !header.fallback && frame && createPortal(frame.actions, header.actions)}
      {failure !== null && (
        <ProductNotice
          product={product}
          title="This product failed to start."
          retry={styleFailed ? () => location.reload() : undefined}
          detail={failure}
          reason="mount"
        />
      )}
    </>
  );
}

function providesHeader(product: ShellProduct): boolean {
  return (
    product.source?.providesHeader ?? product.manifest?.od.app?.loading?.providesHeader ?? false
  );
}

function usesProductStartup(product: ShellProduct) {
  return providesHeader(product) || hasInjectedStartup(product.name);
}

function ProductStartup({
  product,
  warmRestore = false,
}: {
  product: string;
  warmRestore?: boolean;
}) {
  return (
    <div
      className="od-product-loading"
      data-od-header-startup={warmRestore ? undefined : ""}
      data-od-product-pending={product}
      aria-hidden="true"
    />
  );
}

export function ProductRedirect({ to }: { to: string }) {
  const { products } = useShell();
  const product = products.find(({ basePath }) =>
    within(to.split(/[?#]/, 1)[0] ?? "", basePath),
  )?.name;
  return (
    <>
      {product && hasInjectedStartup(product) && <ProductStartup product={product} />}
      <Navigate to={to} replace />
    </>
  );
}

function ProductNotice(props: {
  product: ShellProduct;
  title: string;
  detail?: string;
  reason?: string;
  retry?: (() => void) | undefined;
}) {
  const { locale, t } = useShellLanguage();
  return (
    <section
      role="status"
      className="od-notice od:mx-auto od:max-w-xl od:py-16 od:text-center"
      data-testid="product-notice"
      data-od-notice={props.reason ?? "loading"}
    >
      <h1 className="od:text-xl od:font-semibold">{displayName(props.product, locale)}</h1>
      <p className="od:mt-2">{t(props.title)}</p>
      {props.detail && (
        <p className="od:mt-2 od:text-sm od:text-(--od-color-muted)">{props.detail}</p>
      )}
      {props.retry && (
        <button type="button" className="od:mt-4 od:underline" onClick={props.retry}>
          {t("Reload this page")}
        </button>
      )}
    </section>
  );
}
