type StartupPhase =
  | "registry-ready"
  | "locale-start"
  | "locale-end"
  | "product-import-start"
  | "product-import-end"
  | "mount-start"
  | "mount-end"
  | "header-ready"
  | "font-wait-start"
  | "font-wait-end"
  | "product-visible-commit"
  | "startup-overlay-removed"
  | "transition-start"
  | "transition-ready"
  | "transition-finished"
  | "modal-open";

export function markStartup(phase: StartupPhase) {
  const name = `od:${phase}`;
  if (!performance.getEntriesByName(name, "mark").length) performance.mark(name);
}
