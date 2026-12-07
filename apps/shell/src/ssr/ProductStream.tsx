import {
  Component,
  memo,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useLocation } from "react-router";
import type { ShellProduct } from "../products/catalog.ts";
import { useShell, useShellLanguage } from "../ui/context.ts";
import { LoadingSkeleton, manifestSkeleton } from "../ui/LoadingSkeleton.tsx";
import { ProductRoute } from "../ui/ProductRoute.tsx";
import { stateId, StreamContext, type StreamContent, type StreamSlot } from "./slots.ts";

function SlotHydrated({ name }: { name: string }) {
  const hydration = useContext(StreamContext)?.hydration;
  useEffect(() => hydration?.complete(name), [hydration, name]);
  return null;
}

const subscribe = () => () => {};
const afterHydration = () => true;
const duringHydration = () => false;

export function ProductStream({ product }: { product: ShellProduct }) {
  const stream = useContext(StreamContext);
  const { pathname, search, hash } = useLocation();
  const { products } = useShell();
  const label = useShellLanguage().t("Loading…");
  if (
    !stream?.active ||
    stream.href !== pathname + search + hash ||
    stream.slots[0]?.name !== product.name
  )
    return <ProductRoute product={product} />;
  return stream.slots.map((slot, index) => {
    const item = products.find(({ name }) => name === slot.name);
    return (
      item && (
        <Slot
          key={slot.name}
          slot={slot}
          product={item}
          locale={stream.locale}
          label={label}
          preview={index > 0}
        />
      )
    );
  });
}

const Slot = memo(function Slot({
  slot,
  product,
  locale,
  preview,
  label,
}: {
  slot: StreamSlot & { read: (clientOnly?: boolean) => StreamContent | null };
  product: ShellProduct;
  locale: string;
  preview: boolean;
  label: string;
}) {
  const placeholder = (
    <LoadingSkeleton kind={manifestSkeleton(product.manifest) ?? "gallery"} label={label} />
  );
  const fallback = (
    <>
      <SlotHydrated name={slot.name} />
      <MountAfterHydration
        product={product}
        placeholder={placeholder}
        preview={preview ? { slot, locale } : null}
      />
    </>
  );
  return (
    <div data-od-stream-slot={slot.name}>
      <Suspense fallback={placeholder}>
        <SlotError fallback={fallback}>
          <SlotContent slot={slot} product={product} locale={locale} fallback={fallback} />
        </SlotError>
      </Suspense>
    </div>
  );
});

function SlotContent({
  slot,
  product,
  locale,
  fallback,
}: {
  slot: StreamSlot & { read: (clientOnly?: boolean) => StreamContent | null };
  product: ShellProduct;
  locale: string;
  fallback: ReactNode;
}) {
  const content = slot.read();
  if (!content) return <div data-od-ssr-result={`fallback:${slot.name}`}>{fallback}</div>;
  const { View, data, json } = content;
  return (
    <div data-od-ssr-result={`ready:${slot.name}`}>
      <SlotHydrated name={slot.name} />
      {json && (
        <script id={stateId(slot.name)} type="application/json">
          {json}
        </script>
      )}
      <Handoff selector={content.handoff} product={product}>
        <View data={data} locale={locale} path={slot.path} />
      </Handoff>
    </div>
  );
}

function Handoff({
  selector,
  product,
  children,
}: {
  selector: string | undefined;
  product: ShellProduct;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const start =
    useSyncExternalStore(subscribe, afterHydration, duringHydration) && selector !== undefined;
  useEffect(() => {
    const element = container.current;
    if (!element || mounted || !selector) return;
    const reveal = () => setMounted(true);
    const ready = `:is(${selector}):not([data-od-preparing] *), [data-od-notice]:not([data-od-notice="loading"])`;
    const observer = new MutationObserver(() => {
      if (element.querySelector(ready)) reveal();
    });
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-od-preparing"],
    });
    const deadline = setTimeout(reveal, 20_000);
    if (element.querySelector(ready)) queueMicrotask(reveal);
    return () => {
      clearTimeout(deadline);
      observer.disconnect();
    };
  }, [start, mounted, selector]);
  return (
    <div className="od-stream-handoff">
      {!mounted && children}
      {start && (
        <div
          ref={container}
          className={mounted ? "od-stream-handoff__mounted" : "od-stream-handoff__pending"}
          inert={!mounted}
        >
          <ProductRoute product={product} />
        </div>
      )}
    </div>
  );
}

function MountAfterHydration({
  product,
  placeholder,
  preview,
}: {
  product: ShellProduct;
  placeholder: ReactNode;
  preview: {
    slot: StreamSlot & { read: (clientOnly?: boolean) => StreamContent | null };
    locale: string;
  } | null;
}) {
  const hydrated = useSyncExternalStore(subscribe, afterHydration, duringHydration);
  if (!hydrated) return placeholder;
  if (!preview) return <ProductRoute product={product} />;
  return (
    <Suspense fallback={placeholder}>
      <SlotError fallback={<ProductLink product={product} />}>
        <ClientPreview slot={preview.slot} locale={preview.locale} product={product} />
      </SlotError>
    </Suspense>
  );
}

function ClientPreview({
  slot,
  locale,
  product,
}: {
  slot: StreamSlot & { read: (clientOnly?: boolean) => StreamContent | null };
  locale: string;
  product: ShellProduct;
}) {
  const content = slot.read(true);
  if (!content) return <ProductLink product={product} />;
  return <content.View data={content.data} path={slot.path} locale={locale} />;
}

function ProductLink({ product }: { product: ShellProduct }) {
  return <a href={product.basePath}>{product.manifest?.title ?? product.name}</a>;
}

class SlotError extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
