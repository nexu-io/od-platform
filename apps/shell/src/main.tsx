import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { packageProducts } from "virtual:od-products";
import { CAMPAIGNS_SCRIPT_ID } from "../../../registry/campaign-schema.ts";
import { assertDesktopPreviewAllowed } from "./desktop/pr-preview.ts";
import { discoverDesktop } from "./desktop/host.ts";
import { syncDesktopLocale } from "./desktop/locale.ts";
import { connectDesktopMenu } from "./desktop/menu.ts";
import { syncDesktopConsent } from "./desktop/tracking.ts";
import { installChunkReload } from "./chunk-reload.ts";
import { formatShellMessage, type ShellMessages } from "./i18n/messages.ts";
import { gameFixtureLoader } from "./products/game-fixture-loader.ts";
import { remoteLoader } from "./products/remote-loader.ts";
import { packageLoader } from "./products/sources.ts";
import { loadRegistry, readInlineRegistry, shellAssetBase } from "./registry.ts";
import { installHistoryCoordinator } from "./routing/history.ts";
import { motionExit } from "./routing/motion.ts";
import { createNavigation } from "./routing/navigation.ts";
import { watchReleaseMismatch } from "./routing/release.ts";
import { createShell } from "./shell.ts";
import { bindGameDocument } from "./session/ogsd.ts";
import { markStartup } from "./startup-timing.ts";
import { installShellTelemetry } from "./tracking/shell-events.ts";
import { chunkReloadNotice } from "./ui/chunk-reload-notice.ts";
import { ShellContext, ThemeContext } from "./ui/context.ts";
import { createLeavePrompt, LeaveDialog } from "./ui/LeaveDialog.tsx";
import { createShellRouter } from "./ui/routes.tsx";
import { preserveInjectedStartup } from "./ui/product-startup.ts";
import { preloadStartupProduct } from "./ui/startup-product.ts";
import { MOTION_LOCALE_KEY } from "./storage/legacy-preferences.ts";
import { createPersistence } from "./storage/persistence.ts";
import { bindTheme, createTheme } from "./styles/theme.ts";
import "./styles/shell.css";

assertDesktopPreviewAllowed(window);
const container = document.getElementById("root");
if (!container) throw new Error("#root is missing from index.html");

let currentMessages: (() => ShellMessages | undefined) | undefined;
let telemetry: ReturnType<typeof installShellTelemetry> | undefined;
installChunkReload(
  chunkReloadNotice((key) => formatShellMessage(currentMessages?.(), key)),
  window,
  (outcome) => telemetry?.preloadError(outcome),
);
const storage = { dualWrite: import.meta.env.VITE_OD_STORAGE_DUAL_WRITE !== "0" };
const themeStorage = createPersistence(storage).shell;
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const theme = createTheme(themeStorage, () =>
  bindTheme(document, themeStorage, systemTheme, "web"),
);
// Before any router exists, so it sees every traversal first.
const history = installHistoryCoordinator(window, (traversal) =>
  telemetry?.uncheckedTraversal(traversal),
);
preserveInjectedStartup(container);
const root = createRoot(container);

const desktopDiscovery = discoverDesktop(window);
const registry = readInlineRegistry(document) ?? (await loadRegistry());
const desktop = await desktopDiscovery;
const campaignDocument = document.getElementById(CAMPAIGNS_SCRIPT_ID)?.textContent;
const navigationTiming = performance.getEntriesByType("navigation")[0] as
  | PerformanceNavigationTiming
  | undefined;
const campaignReceipt = navigationTiming?.responseStart;

const leavePrompt = createLeavePrompt();
const shell = createShell({
  registry: registry ?? { products: [] },
  desktop,
  ...(campaignDocument &&
    campaignReceipt && {
      initialCampaigns: {
        document: campaignDocument,
        receivedAt: campaignReceipt,
      },
    }),
  loaders:
    import.meta.env.VITE_OD_DEV_RUNTIME === "1"
      ? [
          await (await import("./products/dev-loader.ts")).loadDevProducts(),
          packageLoader(packageProducts),
        ]
      : [
          remoteLoader(
            document,
            registry?.ogsdGame ? shellAssetBase : registry?.mount?.shellAssetPrefix,
          ),
          packageLoader(packageProducts),
          gameFixtureLoader,
        ],
  productLoadFailed: () => telemetry?.preloadError("abandoned", "motion-release"),
  retryProductLoad: () => {
    telemetry?.preloadError("reload", "motion-release");
    window.location.reload();
  },
  history,
  ...(import.meta.env.VITE_OD_VIEW_PROBE === "1" && {
    viewDataset: document.documentElement.dataset,
  }),
  languages: navigator.languages.length > 0 ? navigator.languages : [navigator.language],
  setDocumentLocale(locale) {
    document.documentElement.lang = locale;
  },
  ask: leavePrompt.ask,
  setDocumentTitle: (title) => {
    document.title = title;
  },
  defaultTitle: document.title,
  storage,
});
if (storage.dualWrite && (registry?.mount || registry?.ogsdGame)) {
  window.addEventListener("storage", (event) => {
    if (event.key === MOTION_LOCALE_KEY) shell.i18n.refreshLocale();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) shell.i18n.refreshLocale();
  });
}
if (registry?.ogsdGame)
  bindGameDocument(shell.session, document, registry.pairedGame, Boolean(registry.studio));
markStartup("registry-ready");
telemetry = installShellTelemetry(shell);
const stopConsent = desktop && syncDesktopConsent(desktop, shell.tracking);
if (document.querySelector('meta[name="od-motion-release-mismatch"]')) {
  telemetry.preloadError("abandoned", "motion-release");
}
const release = watchReleaseMismatch(shell, telemetry.releaseMismatch);
currentMessages = () => shell.i18n.getSnapshot().messages;
if (shell.mount) {
  const initialHref = history.href();
  const stop = shell.session.subscribe(() => {
    if (shell.session.snapshot().pair !== "matched") return;
    stop();
    shell.startBilling();
    shell.campaigns.start();
  });
  if (shell.session.configured && !motionExit(shell.mount, initialHref, initialHref))
    shell.session.start();
} else preloadStartupProduct(shell, window.location);
markStartup("locale-start");
const stopLocale = desktop && (await syncDesktopLocale(desktop, shell.i18n));
await shell.i18n.loadMessages();
markStartup("locale-end");
if (!shell.mount) {
  if (shell.session.configured) shell.session.start();
  shell.startBilling();
}
const router = createShellRouter(shell, registry !== undefined);
shell.navigation = createNavigation({
  router,
  studio: shell.studio,
  mount: shell.mount,
  ogsdGame: registry?.ogsdGame,
  history,
  sessions: shell.sessions,
  guards: shell.guards,
  redirect: (location) => shell.redirect(location),
  products: shell.products.map((product) => product.name),
  goBack: () => window.history.back(),
  afterProductLeave: release.afterProductLeave,
});
window.addEventListener("beforeunload", (event) => {
  const product = shell.sessions.mounted();
  if (!product) return;
  const allowed = shell.guards.confirmClose(product, (requestId) =>
    shell.sessions.emit(product, "chrome@1", "leaveRequested", { reason: "close", requestId }),
  );
  if (!allowed) {
    event.preventDefault();
    event.returnValue = "";
  }
});

const stopMenu = desktop && connectDesktopMenu(desktop, shell.navigation);
const stopFocus = desktop?.subscribe("window", "focus", (payload) => {
  if (typeof payload !== "object" || payload === null || Reflect.get(payload, "focused") !== true)
    return;
  shell.billing.focus();
});
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  stopFocus?.();
  stopMenu?.();
  stopConsent?.();
  stopLocale?.();
  shell.session.dispose();
});

root.render(
  <StrictMode>
    <ShellContext value={shell}>
      <ThemeContext value={theme}>
        <RouterProvider router={router} />
      </ThemeContext>
      <LeaveDialog prompt={leavePrompt} />
    </ShellContext>
  </StrictMode>,
);
if (!shell.mount && !shellAssetBase) shell.campaigns.start();

void desktop?.invoke("window", "rendererReady");
