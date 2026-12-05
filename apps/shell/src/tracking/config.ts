import { isInAppPath, isPlainObject } from "@opendesignai/contracts";

export interface TracertConfig {
  spmA: string | number;
  endpoint?: string;
  environment: "prod" | "test";
  appVersion?: string;
}

export interface TrackingConfig {
  enabled: boolean;
  posthogEnabled: boolean;
  allowlistEnabled: boolean;
  tracert: TracertConfig | null;
}

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);

function endpointOf(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || /[\s?#\\]/u.test(value)) return null;
  if (isInAppPath(value)) return value;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const supported =
    url.protocol === "https:" || (url.protocol === "http:" && loopback.has(url.hostname));
  return supported && !url.username && !url.password ? url.href : null;
}

function parseTracert(value: unknown): TracertConfig | null {
  if (!isPlainObject(value)) return null;
  const raw = typeof value.spmA === "string" ? value.spmA.trim() : value.spmA;
  const numeric = typeof raw === "string" && /^[1-9]\d*$/.test(raw) ? Number(raw) : raw;
  const spmA = typeof numeric === "number" && Number.isSafeInteger(numeric) ? numeric : raw;
  if (typeof spmA !== "number" && typeof spmA !== "string") return null;
  if (typeof spmA === "string" && (!spmA || spmA.length > 256)) return null;
  if (typeof spmA === "number" && (!Number.isSafeInteger(spmA) || spmA <= 0)) return null;
  const endpoint = endpointOf(value.endpoint);
  if (endpoint === null) return null;
  const environment = value.environment === "test" ? "test" : "prod";
  const appVersion = typeof value.appVersion === "string" ? value.appVersion.trim() : "";
  return {
    spmA,
    ...(endpoint ? { endpoint } : {}),
    environment,
    ...(appVersion && appVersion.length <= 128 ? { appVersion } : {}),
  };
}

export function parseTrackingConfig(value: unknown): TrackingConfig | null {
  if (!isPlainObject(value) || typeof value.enabled !== "boolean") return null;
  const posthogEnabled = value.enabled && value.posthogEnabled !== false;
  const tracert = value.enabled ? parseTracert(value.tracert) : null;
  return {
    enabled: posthogEnabled || tracert !== null,
    posthogEnabled,
    allowlistEnabled: value.allowlistEnabled === true,
    tracert,
  };
}

export function servicePath(prefix: string | undefined, path: string): string | undefined {
  return isInAppPath(prefix) && !/[?#]/.test(prefix)
    ? `${prefix.replace(/\/$/, "")}${path}`
    : undefined;
}
