import type { ProductManifest } from "@opendesignai/contracts";

type SkeletonKind = "gallery";

// SSR1 uses a provisional manifest field until the V2/W13 contract is available.
export function manifestSkeleton(manifest: ProductManifest | undefined): SkeletonKind | undefined {
  const app = manifest?.od.app as
    | { loading?: { version?: string; skeleton?: unknown } }
    | undefined;
  const kind =
    app?.loading?.version === "1"
      ? app.loading.skeleton
      : (manifest?.od as { loadingSkeleton?: unknown } | undefined)?.loadingSkeleton;
  return kind === "gallery" ? kind : undefined;
}

export function LoadingSkeleton({ kind, label }: { kind: SkeletonKind; label: string }) {
  return (
    <section
      className="od-loading-skeleton"
      data-od-skeleton={kind}
      aria-busy="true"
      role="status"
      aria-label={label}
    >
      <div aria-hidden="true" className="od-loading-skeleton__intro" />
      <div aria-hidden="true" className="od-loading-skeleton__grid">
        <span />
        <span />
        <span />
        <span />
      </div>
    </section>
  );
}
