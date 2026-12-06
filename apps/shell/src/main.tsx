import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { packageProducts } from "virtual:od-products";
import { installChunkReload } from "./chunk-reload.ts";
import { packageLoader } from "./products/sources.ts";
import { loadRegistry } from "./registry.ts";
import { installHistoryCoordinator } from "./routing/history.ts";
import { createNavigation } from "./routing/navigation.ts";
import { createShell } from "./shell.ts";
import { installShellTelemetry } from "./tracking/shell-events.ts";
import { ShellContext } from "./ui/context.ts";
import { createLeavePrompt, LeaveDialog } from "./ui/LeaveDialog.tsx";
import { createShellRouter } from "./ui/routes.tsx";
import { createPersistence } from "./storage/persistence.ts";
import { bindTheme } from "./styles/theme.ts";
import "./styles/shell.css";

const container = document.getElementById("root");
if (!container) throw new Error("#root is missing from index.html");

installChunkReload();
bindTheme(document, createPersistence().shell, matchMedia("(prefers-color-scheme: dark)"), "web");
let telemetry: ReturnType<typeof installShellTelemetry> | undefined;
// Before any router exists, so it sees every traversal first.
const history = installHistoryCoordinator(window, (traversal) =>
  telemetry?.uncheckedTraversal(traversal),
);
const root = createRoot(container);
root.render(<p className="od-boot od:p-5">Loading…</p>);

const registry = await loadRegistry();

const leavePrompt = createLeavePrompt();
const shell = createShell({
  registry,
  loaders: [packageLoader(packageProducts)],
  history,
  languages: navigator.languages.length > 0 ? navigator.languages : [navigator.language],
  setDocumentLocale(locale) {
    document.documentElement.lang = locale;
  },
  ask: leavePrompt.ask,
  setDocumentTitle: (title) => {
    document.title = title;
  },
  defaultTitle: document.title,
  storage: { dualWrite: import.meta.env.VITE_OD_STORAGE_DUAL_WRITE !== "0" },
});
telemetry = installShellTelemetry(shell);
await shell.i18n.loadMessages();
if (shell.session.configured) shell.session.start();
shell.startBilling();
const router = createShellRouter(shell);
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

root.render(
  <StrictMode>
    <ShellContext value={shell}>
      <RouterProvider router={router} />
      <LeaveDialog prompt={leavePrompt} />
    </ShellContext>
  </StrictMode>,
);
shell.campaigns.start();
