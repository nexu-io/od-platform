/**
 * The host bridge: the only channel between a product and the shell.
 *
 * Shape and rules follow the desktop host contract (`UniversalHostBridge` in
 * openmotion `shared/desktop-contract.ts`): four methods, additive-only, and only
 * capability ids, method names and JSON data cross the boundary. `invoke` never throws;
 * every failure is a `HostInvokeFailure`.
 */

/** Error codes inherited from the desktop host contract, plus the additions listed below. */
export type HostErrorCode =
  | "UNSUPPORTED"
  | "INVALID_PARAMS"
  | "UNAUTHORIZED"
  | "ORIGIN_DENIED"
  | "POLICY_DENIED"
  | "USER_DENIED"
  | "CONFLICT"
  | "BUSY"
  | "NOT_FOUND"
  | "VERIFICATION_FAILED"
  | "TIMEOUT"
  | "EXEC_FAILED"
  | "INTERNAL_ERROR"
  // Added by od-platform:
  | "QUOTA_EXCEEDED"
  | "ABORTED";

/**
 * Every code a host may return today. Hosts only add codes; products must treat a code they
 * do not know like `INTERNAL_ERROR`.
 */
export const HOST_ERROR_CODES: readonly HostErrorCode[] = [
  "UNSUPPORTED",
  "INVALID_PARAMS",
  "UNAUTHORIZED",
  "ORIGIN_DENIED",
  "POLICY_DENIED",
  "USER_DENIED",
  "CONFLICT",
  "BUSY",
  "NOT_FOUND",
  "VERIFICATION_FAILED",
  "TIMEOUT",
  "EXEC_FAILED",
  "INTERNAL_ERROR",
  "QUOTA_EXCEEDED",
  "ABORTED",
];

export type HostError = {
  code: HostErrorCode;
  message: string;
  details?: Record<string, unknown>;
};

export type HostInvokeSuccess<T = unknown> = {
  ok: true;
  data: T;
};

export type HostInvokeFailure = {
  ok: false;
  error: HostError;
};

export type HostInvokeResult<T = unknown> = HostInvokeSuccess<T> | HostInvokeFailure;

export type InvokeOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type HostCapabilityStatus = "available" | "degraded" | "unavailable";

/**
 * One capability as the host offers it. `name` and the major of `version` form the
 * capability id (`session` + `"1.0.0"` → `session@1`). A host may offer several majors of
 * the same name side by side.
 */
export type HostCapabilityDescriptor = {
  name: string;
  version: string;
  status: HostCapabilityStatus;
  reason?: string;
  methods?: readonly string[];
  events?: readonly string[];
};

/** What `info()` returns. Products should not branch on it; use capabilities and `env`. */
export type HostInfo = {
  /** Which host implementation is running, e.g. `od-shell` or `fake` (contract tests). */
  hostKind: string;
  shellVersion: string;
  /** Highest manifest `specVersion` this host accepts. */
  specVersion: string;
  /** The product this bridge instance is bound to: its manifest `name`. */
  product: string;
};

/**
 * The four universal bridge methods. The `capability` argument is a capability id
 * (`session@1`), so calls stay unambiguous when two majors of a capability coexist.
 *
 * - `invoke` never throws and never rejects. Unknown capabilities and methods return
 *   `UNSUPPORTED`; params that are not JSON data return `INVALID_PARAMS`.
 * - `subscribe` never throws; subscribing to an unknown event returns an inert unsubscribe.
 */
export type UniversalHostBridge = {
  info: () => Promise<HostInfo>;
  capabilities: () => Promise<HostCapabilityDescriptor[]>;
  invoke: <T = unknown>(
    capability: string,
    method: string,
    params?: Record<string, unknown>,
    options?: InvokeOptions,
  ) => Promise<HostInvokeResult<T>>;
  subscribe: (
    capability: string,
    event: string,
    callback: (payload: unknown) => void,
  ) => () => void;
};

export function hostOk<T>(data: T): HostInvokeSuccess<T> {
  return { ok: true, data };
}

export function hostErr(
  code: HostErrorCode,
  message: string,
  details?: Record<string, unknown>,
): HostInvokeFailure {
  return details
    ? { ok: false, error: { code, message, details } }
    : { ok: false, error: { code, message } };
}

/** Structural check used by hosts and tests: is `value` a well-formed invoke result? */
export function isHostInvokeResult(value: unknown): value is HostInvokeResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { ok?: unknown; data?: unknown; error?: unknown };
  if (candidate.ok === true) return "data" in candidate;
  if (candidate.ok !== false) return false;
  const error = candidate.error as { code?: unknown; message?: unknown } | undefined;
  return typeof error?.code === "string" && typeof error.message === "string";
}
