/**
 * The contract check a product runs in its own CI: mounts the product into a fake shell and
 * returns a structured report. Framework-agnostic; see `docs/contract.md` for Vitest usage.
 */
import { isPlainObject } from "../json.ts";
import { validateManifest, type ProductManifest } from "../manifest.ts";
import {
  PRODUCT_ROOT_ATTRIBUTE,
  type MountContext,
  type MountHandle,
  type ProductModule,
  type ProductMount,
} from "../mount.ts";
import { negotiate, type NegotiationResult } from "../negotiate.ts";
import { productBinding } from "../product-binding.ts";
import type { BridgeCall } from "../host-bridge.ts";
import { createFakeHost, type FakeHost, type FakeHostOptions } from "./fake-host.ts";
import { watchGlobalEffects, type GlobalEffects } from "./global-effects.ts";
import { watchRuntimeEffects } from "./runtime-effects.ts";

export type CheckId =
  | "unknown"
  | "environment"
  | "manifest.valid"
  | "manifest.negotiation"
  | "mount.handle"
  | "mount.renders"
  | "mount.exercise"
  | "unmount.empties-root"
  | "unmount.no-leftover-nodes"
  | "unmount.releases-subscriptions"
  | "globals.styles"
  | "globals.title"
  | "globals.lang"
  | "capabilities.declared";

export interface CheckResult {
  id: CheckId;
  status: "pass" | "fail" | "skip";
  /** Warnings are reported but do not fail the report. */
  severity: "error" | "warning";
  message: string;
  details: string[];
}

export type RuntimeCheckId =
  | "mount.remount"
  | "unmount.releases-listeners"
  | "unmount.releases-timers"
  | "globals.storage"
  | "globals.history"
  | "globals.custom-elements";

export type RuntimeCheckResult = Omit<CheckResult, "id"> & { id: RuntimeCheckId };

export interface ContractReport {
  /** True when no check failed with severity `error`. */
  ok: boolean;
  product: string | null;
  checks: CheckResult[];
  runtimeChecks?: RuntimeCheckResult[];
  negotiation: NegotiationResult | null;
  /** Every bridge call the product made. */
  calls: BridgeCall[];
}

export interface ExerciseContext {
  element: HTMLElement;
  host: FakeHost;
  context: MountContext;
}

export interface CheckProductOptions {
  /** The parsed `open-design.json`. */
  manifest: unknown;
  /** The product's `mount`. Give `load` instead to also observe styles injected on import. */
  mount?: ProductMount;
  load?: () => ProductModule | Promise<ProductModule>;
  /** Fake host settings; the product name comes from the manifest. */
  host?: Omit<FakeHostOptions, "product">;
  /** Runs while mounted: drive the UI so the product exercises its capabilities. */
  exercise?: (args: ExerciseContext) => void | Promise<void>;
  /** Waits for asynchronous rendering; defaults to two macrotasks. Pass React's `act` here. */
  settle?: () => Promise<void>;
  /** Defaults to `globalThis.document`. */
  document?: Document;
  /** Upper bound for `mount`, `unmount` and `exercise`; defaults to 5000 ms. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const activeDocuments = new WeakSet<Document>();
const runtimeRules = [
  ["storage", "globals.storage", "direct storage writes; use storage@1"],
  ["listeners", "unmount.releases-listeners", "window or document listeners remain after unmount"],
  ["timers", "unmount.releases-timers", "timeouts or intervals remain after unmount"],
  ["history", "globals.history", "history state update left the product base path"],
  ["customElements", "globals.custom-elements", "registered document-wide custom elements"],
] as const;

export async function checkProduct(options: CheckProductOptions): Promise<ContractReport> {
  const checks: CheckResult[] = [];
  const runtimeChecks: RuntimeCheckResult[] = [];
  const add = collectChecks<CheckId>(checks);
  const addRuntime = collectChecks<RuntimeCheckId>(runtimeChecks);

  const problems = validateManifest(options.manifest);
  add(
    "manifest.valid",
    problems.length === 0 ? "pass" : "fail",
    problems.length === 0 ? "manifest is valid" : "manifest is invalid",
    problems.map((problem) => `${problem.path || "(root)"}: ${problem.message}`),
  );
  const manifest = problems.length === 0 ? (options.manifest as ProductManifest) : null;
  const name = isPlainObject(options.manifest) ? options.manifest.name : undefined;
  const product = typeof name === "string" && name !== "" ? name : null;
  // Bind the fake shell the way a real one would, from the manifest (docs/contract.md §1.4).
  const binding = manifest ? productBinding(manifest) : null;
  const host = createFakeHost({
    ...options.host,
    product: product ?? "product",
    ...(binding
      ? {
          storageSchemaVersion: binding.storageSchemaVersion,
          trackingProduct: binding.trackingProduct,
        }
      : {}),
    ...(manifest?.od.storage?.legacyKeys && { legacyKeys: manifest.od.storage.legacyKeys }),
  });
  const negotiation = manifest ? negotiate(manifest, host.offer()) : null;
  if (negotiation) {
    add(
      "manifest.negotiation",
      negotiation.load ? "pass" : "fail",
      negotiation.load
        ? "the fake shell would load this product"
        : `not loaded: ${negotiation.outcome}`,
      [
        ...(negotiation.unsupportedMountVersion === undefined
          ? []
          : [`mount entry version ${negotiation.unsupportedMountVersion} is not supported`]),
        ...negotiation.missingRequired.map((id) => `missing required capability ${id}`),
        ...negotiation.missingOptional.map((id) => `missing optional capability ${id}`),
        ...negotiation.ignoredFields.map((field) => `ignored manifest field ${field}`),
      ],
    );
  } else {
    add("manifest.negotiation", "skip", "skipped: manifest is invalid");
  }

  const doc = options.document ?? (globalThis as { document?: Document }).document;
  if (!doc?.body) {
    add("environment", "fail", "no DOM: run the check in a DOM environment such as happy-dom");
    return finish(product, checks, negotiation, host);
  }
  const available = !activeDocuments.has(doc);
  add(
    "environment",
    available ? "pass" : "fail",
    available ? "DOM available" : "a contract check is already using this document",
  );
  if (!available) return finish(product, checks, negotiation, host);
  if (!negotiation?.load) {
    skipMountChecks(add, "skipped: the shell would not load this product");
    return finish(product, checks, negotiation, host);
  }

  const run: RunOptions = {
    doc,
    host,
    settle: options.settle ?? defaultSettle,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    exercise: options.exercise,
  };
  const mount = options.mount;
  const source = options.load ?? (mount ? () => ({ mount }) : undefined);
  activeDocuments.add(doc);
  try {
    const module = await runMount(run, product ?? "product", source, add, addRuntime);
    addCapabilityCheck(add, host, manifest);
    if (module && ![...checks, ...runtimeChecks].some(isError)) {
      const repeat: CheckResult[] = [];
      const repeatRuntime: RuntimeCheckResult[] = [];
      const addRepeat = collectChecks<CheckId>(repeat);
      await runMount(
        { ...run, exercise: undefined },
        product ?? "product",
        () => module,
        addRepeat,
        collectChecks<RuntimeCheckId>(repeatRuntime),
      );
      addCapabilityCheck(addRepeat, host, manifest);
      const errors = [...repeat, ...repeatRuntime].filter(isError);
      const warnings = repeat.filter(
        (check) => check.status === "fail" && check.severity === "warning",
      );
      addRuntime(
        "mount.remount",
        errors.length ? "fail" : "pass",
        errors.length ? "second mount cycle failed" : "second mount cycle passed",
        errors.flatMap((check) => [`${check.id}: ${check.message}`, ...check.details]),
      );
      for (const warning of warnings) {
        const fresh = warning.details.filter(
          (detail) =>
            !checks.some(
              (check) =>
                check.id === warning.id &&
                check.severity === "warning" &&
                check.details.includes(detail),
            ),
        );
        if (fresh.length > 0) add(warning.id, "fail", warning.message, fresh, "warning");
      }
    }
  } finally {
    activeDocuments.delete(doc);
  }
  return finish(product, checks, negotiation, host, runtimeChecks);
}

type Add<Id = CheckId> = (
  id: Id,
  status: CheckResult["status"],
  message: string,
  details?: string[],
  severity?: CheckResult["severity"],
) => void;

function collectChecks<Id>(checks: (Omit<CheckResult, "id"> & { id: Id })[]): Add<Id> {
  return (id, status, message, details = [], severity = "error") => {
    checks.push({ id, status, severity, message, details });
  };
}

interface RunOptions {
  doc: Document;
  host: FakeHost;
  settle: () => Promise<void>;
  timeoutMs: number;
  exercise: CheckProductOptions["exercise"];
}

async function runMount(
  run: RunOptions,
  product: string,
  source: (() => ProductModule | Promise<ProductModule>) | undefined,
  add: Add,
  addRuntime: Add<RuntimeCheckId>,
): Promise<ProductModule | undefined> {
  const { doc, host } = run;
  const context = host.context();
  const watcher = watchGlobalEffects(doc, product);
  let runtime: ReturnType<typeof watchRuntimeEffects>;
  try {
    runtime = watchRuntimeEffects(doc, context.basePath);
    const bodyBefore = new Set(doc.body.childNodes);
    const headBefore = new Set(doc.head?.childNodes ?? []);
    const element = doc.createElement("div");
    element.setAttribute(PRODUCT_ROOT_ATTRIBUTE, product);
    doc.body.append(element);
    let module: ProductModule | undefined;
    try {
      module = await mountOnce(run, element, context, source, add, () => {
        watcher.captureMounted();
        runtime?.captureMounted();
      });
    } finally {
      element.remove();
    }
    addUnmountChecks(doc, host, bodyBefore, headBefore, add);
    return module;
  } finally {
    try {
      addGlobalChecks(add, watcher.finish());
    } finally {
      const effects = runtime?.finish();
      if (effects?.sharedTextInput) {
        addRuntime(
          "unmount.releases-listeners",
          "fail",
          "kept a shared editor textInput capture listener installed on the first window mount",
          ["window: textInput (capture)"],
          "warning",
        );
      }
      for (const [key, id, message] of runtimeRules) {
        if (!effects) addRuntime(id, "skip", "no window available for this check");
        else if (effects[key].length) addRuntime(id, "fail", message, effects[key]);
        else addRuntime(id, "pass", "no side effects found");
      }
    }
  }
}

async function mountOnce(
  run: RunOptions,
  element: HTMLElement,
  context: MountContext,
  source: (() => ProductModule | Promise<ProductModule>) | undefined,
  add: Add,
  captureMounted: () => void,
): Promise<ProductModule | undefined> {
  const { host, settle, timeoutMs } = run;
  let module: ProductModule | undefined;
  let handle: MountHandle | null = null;
  try {
    if (!source) throw new Error("pass `mount` or `load`");
    module = await withTimeout(Promise.resolve(source()), timeoutMs, "load");
    handle = await withTimeout(Promise.resolve(module.mount(element, context)), timeoutMs, "mount");
    if (typeof handle?.unmount !== "function") throw new Error("mount must return { unmount() }");
    add("mount.handle", "pass", "mount returned a handle with unmount()");
  } catch (error) {
    handle = null;
    add("mount.handle", "fail", `mount failed: ${describeError(error)}`);
  }

  if (handle) {
    let settleError: string | undefined;
    try {
      await withTimeout(Promise.resolve(settle()), timeoutMs, "settle");
    } catch (error) {
      settleError = describeError(error);
    }
    const rendered =
      !settleError &&
      (element.childNodes.length > 0 || (element.shadowRoot?.childNodes.length ?? 0) > 0);
    add(
      "mount.renders",
      rendered ? "pass" : "fail",
      rendered
        ? "rendered into the mount element"
        : settleError
          ? `mount did not settle: ${settleError}`
          : "mount did not render anything into the element",
    );
    if (run.exercise) {
      try {
        await withTimeout(
          Promise.resolve(run.exercise({ element, host, context })),
          timeoutMs,
          "exercise",
        );
        await withTimeout(Promise.resolve(settle()), timeoutMs, "settle");
        add("mount.exercise", "pass", "the exercise step finished");
      } catch (error) {
        add("mount.exercise", "fail", `exercise failed: ${describeError(error)}`);
      }
    }
    try {
      captureMounted();
    } finally {
      await unmount(run, element, handle, add);
    }
  } else {
    add("mount.renders", "skip", "skipped: mount failed");
    add("unmount.empties-root", "skip", "skipped: mount failed");
    captureMounted();
  }
  return module;
}

async function unmount(
  run: RunOptions,
  element: HTMLElement,
  handle: MountHandle,
  add: Add,
): Promise<void> {
  const { host, settle, timeoutMs } = run;
  try {
    host.emit("chrome@1", "leaveRequested", { reason: "unmount" });
    await withTimeout(Promise.resolve(handle.unmount()), timeoutMs, "unmount");
    await withTimeout(Promise.resolve(settle()), timeoutMs, "settle");
    const empty =
      element.childNodes.length === 0 && (element.shadowRoot?.childNodes.length ?? 0) === 0;
    add(
      "unmount.empties-root",
      empty ? "pass" : "fail",
      empty
        ? "unmount emptied the mount element"
        : "nodes remain in the mount element after unmount",
      Array.from(element.childNodes, describeNode),
    );
  } catch (error) {
    add("unmount.empties-root", "fail", `unmount failed: ${describeError(error)}`);
  }
}

function addUnmountChecks(
  doc: Document,
  host: FakeHost,
  bodyBefore: Set<ChildNode>,
  headBefore: Set<ChildNode>,
  add: Add,
): void {
  const bodyLeft = Array.from(doc.body.childNodes).filter((node) => !bodyBefore.has(node));
  const headLeft = Array.from(doc.head?.childNodes ?? []).filter((node) => !headBefore.has(node));
  add(
    "unmount.no-leftover-nodes",
    bodyLeft.length === 0 ? "pass" : "fail",
    bodyLeft.length === 0
      ? "no nodes left in <body>"
      : "nodes left in <body> outside the mount element",
    bodyLeft.map(describeNode),
  );
  if (headLeft.length > 0) {
    add(
      "unmount.no-leftover-nodes",
      "fail",
      "nodes left in <head> (stylesheets usually stay cached; check they are scoped)",
      headLeft.map(describeNode),
      "warning",
    );
  }
  const active = host.activeSubscriptions();
  add(
    "unmount.releases-subscriptions",
    active === 0 ? "pass" : "fail",
    active === 0
      ? "all bridge subscriptions released"
      : `${active} bridge subscription(s) still active`,
  );
}

function addGlobalChecks(add: Add, effects: GlobalEffects): void {
  add(
    "globals.styles",
    effects.styles.length === 0 ? "pass" : "fail",
    effects.styles.length === 0
      ? "no global style changes"
      : `changed the host's global styles; scope styles to [${PRODUCT_ROOT_ATTRIBUTE}]`,
    effects.styles,
  );
  if (effects.unreadableStyles.length > 0) {
    add(
      "globals.styles",
      "fail",
      "some stylesheets could not be inspected",
      effects.unreadableStyles,
      "warning",
    );
  }
  add(
    "globals.title",
    effects.title.length === 0 ? "pass" : "fail",
    effects.title.length === 0
      ? "document.title untouched"
      : "changed document.title; use chrome@1 setTitle",
    effects.title,
  );
  add(
    "globals.lang",
    effects.lang.length === 0 ? "pass" : "fail",
    effects.lang.length === 0
      ? "<html lang> untouched"
      : "changed <html lang>/dir; the shell owns the language (i18n@1)",
    effects.lang,
  );
}

function addCapabilityCheck(add: Add, host: FakeHost, manifest: ProductManifest | null): void {
  if (!manifest) return;
  const declared = new Set<string>([
    ...manifest.od.capabilities,
    ...(manifest.od.optionalCapabilities ?? []),
  ]);
  const undeclared = host.usedCapabilities().filter((id) => !declared.has(id));
  add(
    "capabilities.declared",
    undeclared.length === 0 ? "pass" : "fail",
    undeclared.length === 0
      ? "every capability used is declared in the manifest"
      : "used capabilities the manifest does not declare",
    undeclared.map((id) => `${id} (${usage(host.calls, id)})`),
  );
}

function usage(calls: BridgeCall[], id: string): string {
  const names = new Set<string>();
  for (const call of calls) {
    if (call.kind === "invoke" && call.capability === id) names.add(call.method);
    if (call.kind === "subscribe" && call.capability === id) names.add(`on ${call.event}`);
  }
  return [...names].join(", ");
}

function skipMountChecks(add: Add, message: string): void {
  const ids: CheckId[] = [
    "mount.handle",
    "mount.renders",
    "unmount.empties-root",
    "unmount.no-leftover-nodes",
    "unmount.releases-subscriptions",
    "globals.styles",
    "globals.title",
    "globals.lang",
    "capabilities.declared",
  ];
  for (const id of ids) add(id, "skip", message);
}

function finish(
  product: string | null,
  checks: CheckResult[],
  negotiation: NegotiationResult | null,
  host: FakeHost,
  runtimeChecks?: RuntimeCheckResult[],
): ContractReport {
  const ok = !checks.some(isError) && !runtimeChecks?.some(isError);
  return {
    ok,
    product,
    checks,
    negotiation,
    calls: host.calls,
    ...(runtimeChecks && { runtimeChecks }),
  };
}

function isError(check: Omit<CheckResult, "id">): boolean {
  return check.status === "fail" && check.severity === "error";
}

/** One line per failed or warning check, for assertion messages. */
export function formatReport(report: ContractReport): string {
  const lines = [
    `contract check for ${report.product ?? "(unnamed product)"}: ${report.ok ? "ok" : "FAILED"}`,
  ];
  for (const check of [...report.checks, ...(report.runtimeChecks ?? [])]) {
    if (check.status !== "fail") continue;
    lines.push(`  ${check.severity === "error" ? "✗" : "!"} ${check.id}: ${check.message}`);
    for (const detail of check.details) lines.push(`      ${detail}`);
  }
  return lines.join("\n");
}

/** Throws an `Error` listing the failed checks unless the report is ok. Works with any runner. */
export function assertContract(report: ContractReport): void {
  if (!report.ok) throw new Error(formatReport(report));
}

async function defaultSettle(): Promise<void> {
  for (let i = 0; i < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeNode(node: Node): string {
  if (node.nodeType !== 1) return `#${node.nodeName.toLowerCase().replace(/^#/, "")}`;
  const element = node as Element;
  const id = element.id ? `#${element.id}` : "";
  const classes = element.classList.length > 0 ? `.${[...element.classList].join(".")}` : "";
  return `<${element.tagName.toLowerCase()}${id}${classes}>`;
}
