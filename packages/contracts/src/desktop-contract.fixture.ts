/**
 * Excerpt of the desktop host contract, for the type compatibility test only
 * (desktop-compat.test.ts): the bridge types of openmotion `shared/desktop-contract.ts`
 * (Apache-2.0), copied from the 2026-12-03 snapshot. Only the formatting and the `export`
 * keywords of types the test does not use were changed. Not part of any package entry.
 */
type HostKind = "desktop" | "connect-script";

type HostPlatform = "darwin" | "win32" | "linux";

type HostReleaseChannel = "stable" | "test" | "dev";

type HostRuntimeInfo = {
  hostKind: HostKind;
  shellVersion: string;
  contractVersion: string;
  platform: HostPlatform;
  arch: string;
  releaseChannel: HostReleaseChannel;
  isPackaged: boolean;
  appId?: string;
  productName?: string;
  protocolScheme?: string;
  electronVersion?: string;
  chromeVersion?: string;
  nodeVersion?: string;
  dataDir?: string;
  logDir?: string;
  dataLayoutVersion?: number;
  activeStudioUrl?: string;
  environmentLabel?: string;
  isCustomEnvironment?: boolean;
};

type HostCapabilityStatus = "available" | "degraded" | "unavailable";

export type HostCapabilityDescriptor = {
  name: string;
  version: string;
  status: HostCapabilityStatus;
  reason?: string;
  methods?: readonly string[];
  events?: readonly string[];
};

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
  | "INTERNAL_ERROR";

type HostError = {
  code: HostErrorCode;
  message: string;
  details?: Record<string, unknown>;
};

type HostInvokeSuccess<T = unknown> = {
  ok: true;
  data: T;
};

type HostInvokeFailure = {
  ok: false;
  error: HostError;
};

export type HostInvokeResult<T = unknown> = HostInvokeSuccess<T> | HostInvokeFailure;

/**
 * The four universal bridge methods exposed to allowed top-level Studio pages.
 * All methods and capabilities are additive-only.
 */
export type UniversalHostBridge = {
  info: () => Promise<HostRuntimeInfo>;
  capabilities: () => Promise<HostCapabilityDescriptor[]>;
  invoke: <T = unknown>(
    capability: string,
    method: string,
    params?: Record<string, unknown>,
  ) => Promise<HostInvokeResult<T>>;
  subscribe: (
    capability: string,
    event: string,
    callback: (payload: unknown) => void,
  ) => () => void;
};
