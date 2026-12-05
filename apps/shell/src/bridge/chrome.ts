/**
 * `chrome@1` for one product. Navigation, the leave guard and the title are real in B2a,
 * since mounting and routing depend on them; settings and sign-in arrive with B2b and B2c.
 */
import {
  hostErr,
  hostOk,
  isInAppPath,
  isPlainObject,
  provideCapability,
  type HostCapabilityProvider,
  type LeaveGuard,
  type SignInRequest,
} from "@opendesignai/contracts";

import { isPendingIntent } from "../session/intents.ts";

/** What `chrome@1` needs from the shell, for the product it is bound to. */
export interface ChromeHost {
  navigate(to: string, options: { replace: boolean }): void;
  back(fallback: string): void;
  setTitle(title: string | null): void;
  setLeaveGuard(guard: LeaveGuard | null, id?: string): void;
  confirmLeave?(requestId: string): boolean;
  requestSignIn?(request: SignInRequest): boolean;
}

const invalidPath = (field: string) =>
  hostErr("INVALID_PARAMS", `${field} must be an in-app path (isInAppPath)`);

export function chromeProvider(host: ChromeHost): HostCapabilityProvider {
  return provideCapability("chrome@1", {
    navigate: ({ to, replace }) => {
      if (!isInAppPath(to)) return invalidPath("to");
      host.navigate(to, { replace: replace === true });
      return hostOk(null);
    },
    back: ({ fallback }) => {
      if (fallback !== undefined && !isInAppPath(fallback)) return invalidPath("fallback");
      host.back(fallback ?? "/");
      return hostOk(null);
    },
    openSettings: () => hostErr("UNSUPPORTED", "settings arrive with B2c"),
    requestSignIn: (request) => {
      const { returnTo, intent, mode, hookId, entryId } = request;
      if (returnTo !== undefined && !isInAppPath(returnTo)) return invalidPath("returnTo");
      if (
        (intent !== undefined && !isPendingIntent(intent)) ||
        (mode !== undefined && mode !== "account" && mode !== "guest") ||
        (hookId !== undefined && typeof hookId !== "string") ||
        (entryId !== undefined && typeof entryId !== "string")
      ) {
        return hostErr("INVALID_PARAMS", "Invalid sign-in request");
      }
      return hostOk({ started: host.requestSignIn?.(request) ?? false });
    },
    setTitle: ({ title }) => {
      if (title !== null && typeof title !== "string") {
        return hostErr("INVALID_PARAMS", "title must be a string or null");
      }
      host.setTitle(title);
      return hostOk(null);
    },
    setLeaveGuard: ({ guard, id }) => {
      const valid = guard === null || (typeof guard?.message === "string" && guard.message !== "");
      if (!valid) return hostErr("INVALID_PARAMS", "guard must be null or { message }");
      if (id !== undefined && (typeof id !== "string" || id === "")) {
        return hostErr("INVALID_PARAMS", "id must be a non-empty string");
      }
      const value = guard === null ? null : { message: guard.message };
      if (id === undefined) host.setLeaveGuard(value);
      else host.setLeaveGuard(value, id);
      return hostOk(null);
    },
    ...(host.confirmLeave && {
      confirmLeave: (params: unknown) => {
        const requestId = isPlainObject(params) ? params.requestId : undefined;
        if (typeof requestId !== "string" || requestId === "") {
          return hostErr("INVALID_PARAMS", "requestId must be a non-empty string");
        }
        return host.confirmLeave?.(requestId)
          ? hostOk(null)
          : hostErr("CONFLICT", "the leave request is no longer pending");
      },
    }),
  });
}
