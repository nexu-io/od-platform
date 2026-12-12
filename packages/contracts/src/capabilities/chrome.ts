/**
 * `chrome@1`: the shell frame and navigation. Everything a product used to reach through
 * the shell's `WorkspaceChrome` context: navigating outside its own routes, opening
 * settings, asking for sign-in, the editor's leave guard, and the page title.
 */
import type { PendingIntent } from "./session.ts";
import type { CapabilityDefinition } from "./types.ts";

export const CHROME_HEADER_SLOTS = {
  attribute: "data-od-header-slot",
  brand: "brand",
  actions: "actions",
  variantAttribute: "data-od-header-variant",
  accountMenu: "account-menu",
} as const;

export type NavigateRequest = {
  /** In-app path (`isInAppPath`), e.g. `/explore` or `/settings/models`. */
  to: string;
  replace?: boolean;
};

export type SettingsRequest = {
  /**
   * Settings section id, e.g. `account`, `subscription`, `models`, `providers`, `mcp`,
   * `appearance` (the theme switch).
   */
  section?: string;
  /** Provider id when opening one provider's settings. */
  provider?: string;
  /** Which control opened settings, for attribution. */
  source?: string;
};

export type SignInRequest = {
  /** `account` starts the normal sign-in; `guest` the guest-to-account flow. */
  mode?: "account" | "guest";
  returnTo?: string;
  /** Work to resume after sign-in; stored like `session@1` `savePendingIntent`. */
  intent?: PendingIntent;
  hookId?: string;
  entryId?: string;
};

/**
 * Set while the product has unsaved work. Before the shell leaves the product it emits
 * `leaveRequested`; the product flushes its saves, then confirms or clears its guard. If
 * guards remain after `LEAVE_GUARD_TIMEOUT_MS` without confirmation, the shell asks the user.
 */
export type LeaveGuard = {
  message: string;
};

export const LEAVE_GUARD_TIMEOUT_MS = 10_000;

export type ChromeV1 = {
  methods: {
    navigate: { params: NavigateRequest; result: null };
    /** Goes back in app history; navigates to `fallback` (default `/`) when there is none. */
    back: { params: { fallback?: string }; result: null };
    openSettings: { params: SettingsRequest; result: null };
    requestSignIn: { params: SignInRequest; result: { started: boolean } };
    /** Sets the document title; `null` restores the shell's default. */
    setTitle: { params: { title: string | null }; result: null };
    setLeaveGuard: { params: { guard: LeaveGuard | null; id?: string }; result: null };
    confirmLeave?: { params: { requestId: string }; result: null };
  };
  events: {
    leaveRequested: { reason: "navigate" | "unmount" | "close"; requestId?: string };
  };
};

export const CHROME_V1: CapabilityDefinition = {
  id: "chrome@1",
  methods: ["navigate", "back", "openSettings", "requestSignIn", "setTitle", "setLeaveGuard"],
  optionalMethods: ["confirmLeave"],
  events: ["leaveRequested"],
};
