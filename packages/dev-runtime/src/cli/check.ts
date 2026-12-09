import { checkProduct } from "@opendesignai/contracts/testing";
import { productBinding, type ProductModule } from "@opendesignai/contracts";
import { createHash } from "node:crypto";
import { Window } from "happy-dom";
import { registerHooks, createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import {
  checkArtifact,
  checkPackageDependencies,
  checkSharedRanges,
  checkSource,
} from "./artifact.ts";
import {
  readJson,
  readManifest,
  readRegistration,
  checkTier,
  matchRegistration,
  validateRoutes,
  type Tier,
} from "./product.ts";
import { checkDevNegotiation } from "../negotiation.ts";
import { readShellMeta } from "../shell-meta.ts";

export async function checkApp(manifestPath: string, tier: Tier, budget: number) {
  const manifest = readManifest(manifestPath);
  checkTier(manifest, tier);
  const root = dirname(manifestPath);
  const pkg = readJson(resolve(root, "package.json")) as {
    version?: string;
    exports?: Record<string, string>;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  if (pkg.version !== manifest.version) throw new Error("package version must match manifest");
  const expose = manifest.od.app?.mount.expose ?? "";
  const target = pkg.exports?.[expose];
  if (typeof target !== "string" || !target.startsWith("./dist/"))
    throw new Error("package must export the built mount at the manifest expose (./dist/...)");
  const entry = resolve(root, target);
  checkPackageDependencies(pkg);
  checkSource(root);
  const binding = productBinding(manifest);
  let routes = [...new Set([binding.basePath, ...binding.nav.map(({ href }) => href)])];
  const config = resolve(root, "product.json");
  if (existsSync(config)) {
    const product = readRegistration(config);
    matchRegistration(manifest, product);
    routes = product.smoke.routes;
    budget = Math.min(budget, product.smoke.firstLoadBudget.gzip);
  }
  validateRoutes(manifest.name, routes);
  const artifact = await checkArtifact(root, entry, budget, manifest.name);
  const require = createRequire(manifestPath);
  const installed = readJson(require.resolve("@opendesignai/contracts/package.json")) as {
    version: string;
  };
  const shell = readShellMeta();
  checkSharedRanges(pkg, {
    "@opendesignai/contracts": shell.contractsVersion,
    ...(shell.sdkVersion && { "@opendesignai/shell-sdk": shell.sdkVersion }),
  });
  const negotiation = checkDevNegotiation(manifest, shell, {
    manifestPath,
    productContractsVersion: installed.version,
  });
  if (!negotiation.negotiation.load || negotiation.versionMismatch)
    return { ok: false, tier, negotiation, artifact, tck: [] };
  const tck = [];
  for (const route of routes) {
    const report = await mountRoute(manifest, entry, route);
    tck.push({
      route,
      ok: report.ok,
      checks: [...report.checks, ...(report.runtimeChecks ?? [])].map(
        ({ id, status, severity }) => ({ id, status, severity }),
      ),
    });
    if (
      !report.ok ||
      report.checks.some(({ id, status }) => id === "globals.styles" && status !== "pass")
    )
      return { ok: false, tier, negotiation, artifact, tck };
  }
  return {
    ok: true,
    tier,
    evidence: {
      manifestSha256: createHash("sha256").update(readFileSync(manifestPath)).digest("hex"),
      contractIndexSha256: shell.contractIndexSha256,
    },
    schema: "pass",
    boundary: "pass",
    css: "pass",
    negotiation,
    artifact,
    tck,
  };
}

async function mountRoute(manifest: ReturnType<typeof readManifest>, entry: string, route: string) {
  const window = new Window({
    url: "http://localhost" + route,
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  const properties = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "HTMLElement",
    "Document",
    "DocumentFragment",
    "Text",
    "localStorage",
    "sessionStorage",
    "customElements",
    "Element",
    "Node",
    "HTMLStyleElement",
    "Event",
    "EventTarget",
    "CustomEvent",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const;
  for (const key of properties) {
    const value = key === "window" ? window : window[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        typeof value === "function" && /^[a-z]/.test(key)
          ? Reflect.apply(Function.prototype.bind, value, [window])
          : value,
    });
  }
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
      return next(url, context);
    },
  });
  try {
    return await checkProduct({
      manifest,
      load: () => import(pathToFileURL(entry).href) as Promise<ProductModule>,
    });
  } finally {
    hooks.deregister();
    for (const key of properties) {
      const descriptor = globals[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await window.happyDOM.close();
  }
}
