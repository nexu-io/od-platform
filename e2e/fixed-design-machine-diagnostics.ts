import {
  DESIGN_MACHINE_ORIGIN,
  designMachineRoute,
  designMachineApiPath,
} from "../registry/design-test-machine.ts";
import { productApiPrefix, productBasePath } from "../packages/contracts/src/product-binding.ts";

const projectApi = designMachineApiPath("projects") + "/";
const projectPage = productBasePath("design") + "/projects/";
const methods = new Set(["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"]);

/** Only scoped, public asset paths and fixed route shapes; never query strings, credentials or project data. */
export function diagnosticPath(input: string, method: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return "<invalid-url>";
  }
  if (url.origin !== DESIGN_MACHINE_ORIGIN || url.username || url.password) return "<other-origin>";
  const path = url.pathname;
  if (!designMachineRoute(url, method)) {
    for (const prefix of [
      "/__od/",
      "/assets/",
      productApiPrefix("design") + "/",
      productApiPrefix(""),
      "/design/",
    ])
      if (path.startsWith(prefix)) return prefix + "<blocked>";
    return "/<blocked>";
  }
  if (path.startsWith(projectApi) || path.startsWith(projectPage)) {
    const prefix = path.startsWith(productApiPrefix("")) ? projectApi : projectPage;
    const [, ...parts] = path.slice(prefix.length).split("/");
    const tail = parts.join("/");
    if (/^conversations\/[^/]+(?:\/.*)?$/u.test(tail))
      return (
        prefix +
        "<project>/conversations/<conversation>" +
        (tail.endsWith("/messages")
          ? "/messages"
          : tail.endsWith("/comments")
            ? "/comments"
            : "/<file>")
      );
    if (/^preview\/[^/]+(?:\/.*)?$/u.test(tail))
      return prefix + "<project>/preview/<scope>/" + (tail.endsWith("/renew") ? "renew" : "<file>");
    if (/^(?:raw|files)\//u.test(tail)) return prefix + "<project>/" + parts[0] + "/<file>";
    return prefix + "<project>" + (tail ? "/" + tail : "");
  }
  return path;
}

export type HttpDiagnostic = {
  method: string;
  path: string;
  result: number | "scope-blocked" | "transport-failed" | "fulfill-failed";
};

export class AcceptanceDiagnostics {
  readonly first: HttpDiagnostic[] = [];
  readonly last: HttpDiagnostic[] = [];
  readonly consoleErrors: Record<"csp" | "importmap" | "module" | "network" | "other", number> = {
    csp: 0,
    importmap: 0,
    module: 0,
    network: 0,
    other: 0,
  };
  total = 0;

  record(method: string, url: string, result: HttpDiagnostic["result"]) {
    const entry = {
      method: methods.has(method) ? method : "OTHER",
      path: diagnosticPath(url, method),
      result,
    };
    this.total++;
    if (this.first.length < 32) this.first.push(entry);
    else {
      this.last.push(entry);
      if (this.last.length > 48) this.last.shift();
    }
  }

  consoleError(message: string) {
    const category = /content security policy|violates.*directive/iu.test(message)
      ? "csp"
      : /import\s*map/iu.test(message)
        ? "importmap"
        : /module|mime type/iu.test(message)
          ? "module"
          : /failed to load resource|net::err|network/iu.test(message)
            ? "network"
            : "other";
    this.consoleErrors[category]++;
  }
}
