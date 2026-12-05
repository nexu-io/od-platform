/**
 * Development runtime for product repositories.
 *
 * B0 placeholder. B6 turns this into a package that lets a product repository
 * (for example openmotion) start its app inside a published shell with one
 * command, without cloning od-platform.
 */
import { isProductName } from "@opendesignai/contracts";

export interface DevRuntimeOptions {
  /** Product name from the product's `open-design.json`. */
  product: string;
  /** Where the product's dev server runs, an `http:` or `https:` URL, e.g. `http://localhost:5173`. */
  appUrl: string;
  /** Where the product's backend runs, an `http:` or `https:` URL; omit to point at a test lane. */
  serviceUrl?: string;
}

export function validateDevRuntimeOptions(options: DevRuntimeOptions): string[] {
  const problems: string[] = [];
  if (!isProductName(options.product)) problems.push(`invalid product name: ${options.product}`);
  if (!isHttpUrl(options.appUrl)) {
    problems.push(`invalid appUrl: ${options.appUrl} (http: or https: only)`);
  }
  if (options.serviceUrl !== undefined && !isHttpUrl(options.serviceUrl)) {
    problems.push(`invalid serviceUrl: ${options.serviceUrl} (http: or https: only)`);
  }
  return problems;
}

/** True for an `http:` or `https:` URL; `javascript:`, `file:`, `data:` and the rest are refused. */
function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}
