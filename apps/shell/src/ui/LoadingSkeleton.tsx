import type { ProductManifest } from "@opendesignai/contracts";

type SkeletonKind = "gallery";

export function manifestSkeleton(manifest: ProductManifest | undefined): SkeletonKind | undefined {
  const legacy = (manifest?.od as { loadingSkeleton?: unknown } | undefined)?.loadingSkeleton;
  return manifest?.od.app?.loading?.version === "1" || legacy === "gallery" ? "gallery" : undefined;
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
