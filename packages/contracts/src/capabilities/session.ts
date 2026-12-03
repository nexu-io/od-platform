/**
 * `session@1`: who is signed in, and how a product reports that its own API rejected the
 * session. Products never see tokens or cookies; the shell owns sign-in (see `chrome@1`
 * `requestSignIn`).
 */
import type { JsonObject } from "../json.ts";
import type { CapabilityDefinition } from "./types.ts";

/** Products must treat a state they do not know like `unavailable`. */
export type SessionState = "signed-in" | "signed-out" | "reauth-required" | "unavailable";

export type SessionAccount = {
  state: SessionState;
  user?: { id: string; name?: string; email?: string; avatarUrl?: string };
  workspace?: { id: string; name: string; role: "owner" | "admin" | "editor" | "viewer" };
  /** True when the environment lets signed-out visitors use products as guests. */
  guestMode?: boolean;
};

/** What a product saw when its own service rejected a request. */
export type AuthFailure = {
  status: number;
  /** Machine-readable code from the service response, e.g. `auth_required`. */
  code?: string;
  message?: string;
  /** Where to return after the user signs in again; defaults to the current location. */
  returnTo?: string;
};

export type AuthFailureOutcome = {
  /** True when the shell recognised the failure and is showing its recovery flow. */
  handled: boolean;
  kind?: "auth_required" | "auth_unavailable";
  sessionExpired?: boolean;
};

/**
 * Work a signed-out user started, kept across the sign-in redirect so the product can
 * resume it. The shell expires intents after 30 minutes.
 */
export type PendingIntent = {
  action: string;
  returnTo: string;
  idempotencyKey?: string;
  data?: JsonObject;
};

export type SessionV1 = {
  methods: {
    getAccount: { params: { refresh?: boolean }; result: SessionAccount };
    reportAuthFailure: { params: AuthFailure; result: AuthFailureOutcome };
    savePendingIntent: { params: { intent: PendingIntent }; result: null };
    readPendingIntent: { params: Record<string, never>; result: { intent: PendingIntent | null } };
    clearPendingIntent: { params: Record<string, never>; result: null };
  };
  events: {
    accountChanged: SessionAccount;
  };
};

export const SESSION_V1: CapabilityDefinition = {
  id: "session@1",
  methods: [
    "getAccount",
    "reportAuthFailure",
    "savePendingIntent",
    "readPendingIntent",
    "clearPendingIntent",
  ],
  events: ["accountChanged"],
};
