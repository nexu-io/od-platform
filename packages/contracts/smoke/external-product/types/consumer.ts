// Compile-only. scripts/check-contract-pack.mjs runs `tsc --noEmit` (TypeScript 7, strict, no
// skipLibCheck) on this file against the packed tarballs, once with bundler resolution and once
// with Node's: the published declarations of every entry must resolve and type-check in a
// product. Nothing here runs.
import type { MountContext, MountHandle, ProductModule } from "@opendesignai/contracts";
import { isInAppPath, validateManifest } from "@opendesignai/contracts";
import schema from "@opendesignai/contracts/schema/product-manifest.v1.json" with { type: "json" };
import { assertContract, checkProduct, createFakeHost } from "@opendesignai/contracts/testing";
import { connectShell, type ShellSdk } from "@opendesignai/shell-sdk";
import { ShellProvider, createI18n, createTracker } from "@opendesignai/shell-sdk/react";
import { createElement } from "react";

const { I18nProvider } = createI18n({
  languages: [{ locale: "en", label: "English" }],
  translate: (_locale, message) => message,
});
export const tracker = createTracker<{ acme_opened: { locale: string } }>();

export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const sdk: ShellSdk = await connectShell(ctx.bridge);
  const result = await sdk.projects.setActive({ project: { id: "p_1", href: "/acme/p_1" } });
  if (!result.ok) el.dataset.error = result.error.code;
  el.dataset.inApp = String(isInAppPath(ctx.basePath));
  el.dataset.tree = typeof createElement(
    ShellProvider,
    { context: ctx, sdk },
    createElement(I18nProvider, null),
  );
  void tracker.track("acme_opened", { locale: ctx.locale });
  return { unmount: () => el.replaceChildren() };
}

export const product: ProductModule = { mount };

export async function contract(): Promise<void> {
  const manifest: unknown = { specVersion: "1", name: "acme", version: "0.0.0" };
  const problems: { path: string; message: string }[] = validateManifest(manifest);
  const host = createFakeHost({ product: "acme" });
  const report = await checkProduct({ manifest, load: async () => product });
  if (problems.length === 0 && host.state.activeProject === null) assertContract(report);
}

export const schemaId: string = String(schema.$id);
