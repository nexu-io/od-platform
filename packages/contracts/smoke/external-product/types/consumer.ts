// Compile-only. scripts/check-contract-pack.ts runs `tsc --noEmit` (TypeScript 7, strict, no
// skipLibCheck) on this file against the packed tarballs, once with bundler resolution and once
// with Node's: the published declarations of every entry must resolve and type-check in a
// product. Nothing here runs.
import type {
  HostInvokeResult,
  InvokeOptions,
  LegacyStorageKey,
  MountContext,
  MountHandle,
  ProductApp,
  ProductLoadingEntry,
  ProductModule,
} from "@opendesignai/contracts";
import {
  isInAppPath,
  isProductLoadingEntry,
  negotiateLocale,
  validateManifest,
} from "@opendesignai/contracts";
import schema from "@opendesignai/contracts/schema/product-manifest.v1.json" with { type: "json" };
import {
  assertContract,
  checkProduct,
  createFakeHost,
  requestFakeLeave,
} from "@opendesignai/contracts/testing";
import {
  confirmLeave,
  connectShell,
  shellFetch,
  subscribeReleaseMismatch,
  withInvokeOptions,
  type CampaignPlacement,
  type CampaignsClient,
  type ShellSdk,
  type ViewReport,
} from "@opendesignai/shell-sdk";
import {
  ShellProvider,
  createI18n,
  createTracker,
  useLeaveGuard,
} from "@opendesignai/shell-sdk/react";
import { createElement } from "react";

const { I18nProvider } = createI18n({
  languages: [{ locale: "en", label: "English" }],
  translate: (_locale, message) => message,
});
export const tracker = createTracker<{ acme_opened: { locale: string } }>();

function Guard(): null {
  useLeaveGuard("Unsaved changes", { onLeave() {} });
  return null;
}

export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const sdk: ShellSdk = await connectShell(ctx.bridge);
  const options: InvokeOptions = { timeoutMs: 5_000 };
  const result = await withInvokeOptions(sdk, options).projects.setActive({
    project: { id: "p_1", href: "/acme/p_1" },
  });
  if (!result.ok) el.dataset.error = result.error.code;
  const campaigns: CampaignsClient | undefined = sdk.campaigns;
  const activity = await campaigns?.list({ placement: "acme:showcase" });
  const active: CampaignPlacement | undefined = activity?.ok
    ? activity.data.placements[0]
    : undefined;
  if (active) el.dataset.campaign = active.campaignId;
  if (active?.href) el.dataset.campaignHref = active.href;
  el.dataset.inApp = String(isInAppPath(ctx.basePath));
  el.lang = negotiateLocale(ctx.locale, ["en", "zh-CN"]) ?? "en";
  el.dataset.tree = typeof createElement(
    ShellProvider,
    { context: ctx, sdk },
    createElement(I18nProvider, null, createElement(Guard)),
  );
  void tracker.track("acme_opened", { locale: ctx.locale });
  return { unmount: () => el.replaceChildren() };
}

export const product: ProductModule = { mount };

export async function contract(): Promise<void> {
  const manifest: unknown = { specVersion: "1", name: "acme", version: "0.0.0" };
  const problems: { path: string; message: string }[] = validateManifest(manifest);
  const legacyKey: LegacyStorageKey = { key: "drafts", legacy: "acme-drafts" };
  const host = createFakeHost({ product: "acme", legacyKeys: [legacyKey] });
  const sdk = await connectShell(host.bridge);
  await sdk.chrome.setLeaveGuard({ guard: { message: "Unsaved changes" } });
  const off = sdk.chrome.on("leaveRequested", async ({ requestId }) => {
    if (requestId === undefined) return;
    const result: HostInvokeResult<null> = await confirmLeave(sdk, requestId);
    if (!result.ok) throw new Error(result.error.message);
  });
  const left = await requestFakeLeave(host);
  off();
  const report = await checkProduct({ manifest, load: async () => product });
  if (left && problems.length === 0 && host.state.activeProject === null) assertContract(report);
}

export const schemaId: string = String(schema.$id);

export function startupApp(loading: unknown): ProductApp {
  const app: ProductApp = {
    mount: { expose: "./AcmeStudio", version: "1" },
    preload: ["./AcmeStudio"],
  };
  if (isProductLoadingEntry(loading)) {
    const entry: ProductLoadingEntry = loading;
    app.loading = entry;
  }
  return app;
}

export async function reportAndFetch(sdk: ShellSdk, href: string): Promise<Response> {
  const report: ViewReport = { href, view: { route: "home", params: {} } };
  const off = subscribeReleaseMismatch(() => {});
  try {
    await sdk.reportView?.(report);
    return await (sdk.fetch ?? shellFetch)(href);
  } finally {
    off();
  }
}
