export { buildLocalStudios } from "./local-studios.ts";
import { isProductName } from "@opendesignai/contracts";

export { createLocalDesignKey } from "./local-design.ts";
export {
  createDevGatewayMiddleware,
  startLocalMotionSession,
  type DevGatewayOptions,
} from "./gateway.ts";
export {
  checkDevNegotiation,
  formatNegotiationDiagnostics,
  type DevNegotiationDiagnostics,
  type DevNegotiationOptions,
} from "./negotiation.ts";
export { readShellMeta, type ShellMeta } from "./shell-meta.ts";

export interface DevRuntimeOptions {
  product: string;
  appUrl: string;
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

function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}
