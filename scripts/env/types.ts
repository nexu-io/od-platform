export type State = "matched" | "drift" | "rolling" | "unavailable" | "stale" | "unconfigured";

export interface Layer {
  state: State;
  reason: string;
}

export function layer(state: State, reason: string): Layer {
  return { state, reason };
}

interface Product {
  orbitApp?: string;
  argo?: string;
  workload: string;
  package: string;
  expectedDigest?: string;
}

interface Archive {
  bucket: string;
  region: string;
}

export interface Environment {
  orbitApp: string;
  orbitEnvironment: string;
  context: string;
  cluster: string;
  namespace: string;
  argo?: string;
  gateway: string;
  url: string;
  orbitTargetUrl?: string;
  archive?: Archive;
  registryScopes?: string[][];
  apps: Record<string, Product>;
}

export interface Scope {
  environment: string;
  app: string;
}

export interface Readers {
  orbit(args: string[]): Promise<unknown>;
  kube(config: Environment, namespace: string, args: string[]): Promise<unknown>;
  header(url: string): Promise<unknown>;
  registry(url: string): Promise<unknown>;
  archive(config: Archive, digest: string, fixedDesign: boolean): Promise<unknown>;
  evidence(scope: Scope, name: string): Promise<unknown>;
  now(): number;
}

const freshMs = 15 * 60 * 1000;

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function decode(value: unknown): Record<string, unknown> {
  try {
    return record(typeof value === "string" ? JSON.parse(value) : value);
  } catch {
    return { failed: true };
  }
}

export function httpsOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
    ? url.origin
    : null;
}

export function digest(value: unknown): string | null {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value) ? value : null;
}

export function imageDigest(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return digest(value.split("@").at(-1));
}

export function hash(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

export function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function identifier(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,127}$/.test(value) ? value : null;
}

export function timestamp(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;
}

export function fresh(value: string | null, now: number) {
  return value !== null && Date.parse(value) <= now && now - Date.parse(value) <= freshMs;
}

export function aggregate(layers: Layer[]): State {
  const order: State[] = ["unavailable", "stale", "unconfigured", "drift", "rolling", "matched"];
  return order.find((state) => layers.some((item) => item.state === state)) ?? "unavailable";
}
