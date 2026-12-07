import { useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useOutletContext } from "react-router";
import { createPortal } from "react-dom";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { displayName, type ShellProduct } from "../products/catalog.ts";
import { loadProductModule, type ProductLoad } from "../products/load.ts";
import { startMount } from "../products/mount-session.ts";
import type { ProductModule } from "@opendesignai/contracts";
import { DocumentContext, useShell, useShellLanguage } from "./context.ts";
import { LoadingSkeleton, manifestSkeleton } from "./LoadingSkeleton.tsx";
import { DevNegotiationPanel } from "./DevNegotiationPanel.tsx";
import { connectProductHeader, type ProductHeaderContext } from "./product-header.ts";

/** The route of one product, `/<name>/*`: loads its module and mounts it, or shows why not. */
export function ProductRoute({
  product,
  onSettled,
}: {
  product: ShellProduct;
  onSettled?: (() => void) | undefined;
}) {
  const { navigation } = useShell();
  const prototype = useContext(DocumentContext) !== null;
  const { t } = useShellLanguage();
  const leaving = useSyncExternalStore(
    navigation.subscribe,
    navigation.leaving,
    navigation.leaving,
  );
  const load = useProductLoad(product);
  useEffect(() => {
    if (load?.status === "failed") onSettled?.();
  }, [load, onSettled]);
  useEffect(() => () => navigation.left(product.name), [navigation, product.name]);
  if (leaving === product.name) return <section className="od-product-host" aria-busy="true" />;
  if (!load) {
    const skeleton = prototype && manifestSkeleton(product.manifest);
    return skeleton ? (
      <LoadingSkeleton kind={skeleton} label={t("Loading…")} />
    ) : (
      <ProductNotice product={product} title="Loading…" />
    );
  }
  if (load.status === "failed") {
    const notice = (
      <ProductNotice
        product={product}
        title="This product cannot be opened here."
        detail={load.detail}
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
  return <ProductHost product={product} module={load.module} onSettled={onSettled} />;
}

function useProductLoad(product: ShellProduct): ProductLoad | null {
  const [load, setLoad] = useState<{ product: string; result: ProductLoad } | null>(null);
  useEffect(() => {
    let live = true;
    void loadProductModule(product).then((result) => {
      if (live) setLoad({ product: product.name, result });
    });
    return () => {
      live = false;
    };
  }, [product]);
  return load?.product === product.name ? load.result : null;
}

function ProductHost({
  product,
  module,
  onSettled,
}: {
  product: ShellProduct;
  module: ProductModule;
  onSettled?: (() => void) | undefined;
}) {
  const shell = useShell();
  const frame = useOutletContext<ProductHeaderContext | null>();
  const setHeader = frame?.setHeader;
  const owner = useId();
  const header = frame?.header?.owner === owner ? frame.header : null;
  const container = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const element = container.current;
    if (!element || shell.history.href().split(/[/?#]/)[1] !== product.name) return;
    const name = product.name;
    let guardActive = true;
    const bridge = createProductBridge(
      name,
      shell.providersFor(name, () => guardActive),
    );
    let finish = () => {};
    const disposed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const unregister = shell.sessions.register(name, { emit: bridge.emit, disposed });
    let disconnectHeader: (() => void) | undefined;
    const session = startMount(element, {
      product: name,
      module,
      bridge,
      context: {
        bridge: bridge.bridge,
        basePath: product.basePath,
        locale: shell.locale,
        env: { mode: "web", features: { ...product.features } },
      },
      onMounted() {
        onSettled?.();
        if (setHeader)
          disconnectHeader = connectProductHeader(session.element, name, owner, setHeader);
      },
      onError(error) {
        setFailure(error instanceof Error ? error.message : String(error));
        onSettled?.();
      },
    });
    return () => {
      disconnectHeader?.();
      guardActive = false;
      shell.guards.clear(name);
      shell.projects.clear(name);
      void session.dispose().finally(() => {
        shell.resetTitle(name);
        unregister();
        finish();
      });
    };
  }, [shell, product, module, owner, setHeader, onSettled]);
  return (
    <>
      <div ref={container} className="od-product-host" hidden={failure !== null} />
      {header && frame && createPortal(frame.brand, header.brand)}
      {header && frame && createPortal(frame.actions, header.actions)}
      {failure !== null && (
        <ProductNotice
          product={product}
          title="This product failed to start."
          detail={failure}
          reason="mount"
        />
      )}
    </>
  );
}

function ProductNotice(props: {
  product: ShellProduct;
  title: string;
  detail?: string;
  reason?: string;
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
    </section>
  );
}
