/**
 * Development runtime for product repositories.
 *
 * B0 placeholder. B6 turns this into a package that lets a product repository
 * (for example openmotion) start its app inside a published shell with one
 * command, without cloning od-platform.
 */
import { isProductName } from "@open-design/contracts";

export interface DevRuntimeOptions {
  /** Product name from the product's `open-design.json`. */
  product: string;
  /** Where the product's dev server runs, e.g. `http://localhost:5173`. */
  appUrl: string;
  /** Where the product's backend runs; omit to point at a test lane. */
  serviceUrl?: string;
}

export function validateDevRuntimeOptions(options: DevRuntimeOptions): string[] {
  const problems: string[] = [];
  if (!isProductName(options.product)) problems.push(`invalid product name: ${options.product}`);
  if (!URL.canParse(options.appUrl)) problems.push(`invalid appUrl: ${options.appUrl}`);
  if (options.serviceUrl !== undefined && !URL.canParse(options.serviceUrl)) {
    problems.push(`invalid serviceUrl: ${options.serviceUrl}`);
  }
  return problems;
}
