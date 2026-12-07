import { createRoot, hydrateRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { packageProducts } from "virtual:od-products";
import { isShellLocale } from "../../../registry/shell-locales.ts";
import { installChunkReload } from "./chunk-reload.ts";
import { packageLoader } from "./products/sources.ts";
import { loadRegistry, readInlineRegistry } from "./registry.ts";
import { installHistoryCoordinator } from "./routing/history.ts";
import { createNavigation } from "./routing/navigation.ts";
import { createShell } from "./shell.ts";
import { bootstrapId, readBootstrap } from "./ssr/bootstrap.ts";
import { createClientStream } from "./ssr/product-client.ts";
import { StreamContext } from "./ssr/slots.ts";
import { localeCookie, themeCookie } from "./ssr/preferences.ts";
import { installShellTelemetry } from "./tracking/shell-events.ts";
import { createLeavePrompt } from "./ui/LeaveDialog.tsx";
import { createShellRouter } from "./ui/routes.tsx";
import { preserveInjectedStartup } from "./ui/product-startup.ts";
import { ShellApp } from "./ui/ShellApp.tsx";
import { createPersistence } from "./storage/persistence.ts";
import { readPreference } from "./storage/preference.ts";
import { bindTheme, createTheme } from "./styles/theme.ts";
import "./styles/shell.css";

function preferenceCookie(name: string, value: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  try {
    document.cookie = `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  } catch {
    // fail-open: blocked cookies must not prevent shell startup.
  }
}

async function start(container: HTMLElement) {
  installChunkReload();
  const seed = document.getElementById(bootstrapId);
  const bootstrap = readBootstrap(seed?.textContent, location.pathname + location.search);
  const initial = bootstrap?.document;
  const hydrating = !!initial?.hydrate && !location.hash;
  if (seed && !bootstrap) document.documentElement.removeAttribute("data-od-ssr");

  const storage = { dualWrite: import.meta.env.VITE_OD_STORAGE_DUAL_WRITE !== "0" };
  const themeStorage = createPersistence(storage).shell;
  const systemTheme = matchMedia("(prefers-color-scheme: dark)");
  let applyClientTheme: (() => void) | undefined;
  const theme = createTheme(
    themeStorage,
    () => {
      if (hydrating && applyClientTheme === undefined) {
        let unbind: (() => void) | undefined;
        applyClientTheme = () => {
          unbind ??= bindDocumentTheme();
        };
        return () => unbind?.();
      }
      return bindDocumentTheme();
    },
    initial?.theme,
  );

  function bindDocumentTheme() {
    return bindTheme(
      document,
      themeStorage,
      systemTheme,
      "web",
      initial && {
        fallback: initial.theme,
        onApplied: (value) => preferenceCookie(themeCookie, value),
      },
    );
  }

  let telemetry: ReturnType<typeof installShellTelemetry> | undefined;
  // Install before any router can observe a traversal.
  const history = installHistoryCoordinator(window, (traversal) =>
    telemetry?.uncheckedTraversal(traversal),
  );
  if (!hydrating) preserveInjectedStartup(container);
  const root = hydrating ? undefined : createRoot(container);
  const registry = bootstrap?.registry ?? readInlineRegistry(document) ?? (await loadRegistry());
  const leavePrompt = createLeavePrompt();
  const shell = createShell({
    registry: registry ?? { products: [] },
    loaders:
      import.meta.env.VITE_OD_DEV_RUNTIME === "1"
        ? [
            await (await import("./products/dev-loader.ts")).loadDevProducts(),
            packageLoader(packageProducts),
          ]
        : [packageLoader(packageProducts)],
    history,
    languages: navigator.languages.length > 0 ? navigator.languages : [navigator.language],
    initialLocale: initial?.locale,
    setDocumentLocale(locale) {
      document.documentElement.lang = locale;
      if (initial) preferenceCookie(localeCookie, locale);
    },
    ask: leavePrompt.ask,
    setDocumentTitle: (title) => {
      document.title = title;
    },
    defaultTitle: document.title,
    storage,
  });
  const startSession = () => {
    if (shell.session.configured) shell.session.start();
    shell.startBilling();
  };
  if (!hydrating) telemetry = installShellTelemetry(shell);
  await shell.i18n.loadMessages();
  if (!hydrating) startSession();
  const router = createShellRouter(shell, registry !== undefined);
  shell.navigation = createNavigation({
    router,
    history,
    sessions: shell.sessions,
    guards: shell.guards,
    products: shell.products.map((product) => product.name),
    goBack: () => window.history.back(),
  });
  window.addEventListener("beforeunload", (event) => {
    const product = shell.sessions.mounted();
    if (!product) return;
    const allowed = shell.guards.confirmClose(product, (requestId) =>
      shell.sessions.emit(product, "chrome@1", "leaveRequested", { reason: "close", requestId }),
    );
    if (!allowed) event.preventDefault();
  });

  const onHydrated = () => {
    if (telemetry) return;
    applyClientTheme?.();
    const saved = readPreference(shell.storage, "locale");
    if (isShellLocale(saved) && saved !== initial?.locale)
      void shell.i18n.setLocale({ locale: saved });
    telemetry = installShellTelemetry(shell);
    startSession();
    shell.campaigns.start();
  };
  const stream =
    hydrating && initial.stream
      ? createClientStream(initial.stream, initial.href, initial.locale, shell.products)
      : null;
  if (stream) {
    const unsubscribe = router.subscribe(({ location }) => {
      if (location.pathname + location.search + location.hash === stream.href) return;
      stream.active = false;
      stream.hydration?.finish();
      unsubscribe();
    });
  }
  const app = (
    <ShellApp
      shell={shell}
      theme={theme}
      leavePrompt={leavePrompt}
      prototype={!!initial}
      hydrating={hydrating}
      {...(stream?.hydration && { streamHydration: stream.hydration })}
      {...(hydrating && { onHydrated })}
    >
      <StreamContext value={stream}>
        <RouterProvider router={router} />
      </StreamContext>
    </ShellApp>
  );
  if (root) {
    root.render(app);
    shell.campaigns.start();
  } else {
    hydrateRoot(container, app);
  }
}

if (typeof document !== "undefined") {
  const container = document.getElementById("root");
  if (!container) throw new Error("#root is missing from index.html");
  // Keep the composed product graph independent of the browser entry and its preload polyfill.
  await start(container);
}
