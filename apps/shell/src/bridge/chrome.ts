/**
 * `chrome@1` for one product. Navigation, the leave guard and the title are real in B2a,
 * since mounting and routing depend on them; settings and sign-in arrive with B2b and B2c.
 */
import {
  hostErr,
  hostOk,
  isInAppPath,
  provideCapability,
  type HostCapabilityProvider,
  type LeaveGuard,
} from "@opendesignai/contracts";

/** What `chrome@1` needs from the shell, for the product it is bound to. */
export interface ChromeHost {
  navigate(to: string, options: { replace: boolean }): void;
  back(fallback: string): void;
  setTitle(title: string | null): void;
  setLeaveGuard(guard: LeaveGuard | null): void;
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
    requestSignIn: ({ returnTo }) =>
      returnTo !== undefined && !isInAppPath(returnTo)
        ? invalidPath("returnTo")
        : hostOk({ started: false }),
    setTitle: ({ title }) => {
      if (title !== null && typeof title !== "string") {
        return hostErr("INVALID_PARAMS", "title must be a string or null");
      }
      host.setTitle(title);
      return hostOk(null);
    },
    setLeaveGuard: ({ guard }) => {
      const valid = guard === null || (typeof guard?.message === "string" && guard.message !== "");
      if (!valid) return hostErr("INVALID_PARAMS", "guard must be null or { message }");
      host.setLeaveGuard(guard === null ? null : { message: guard.message });
      return hostOk(null);
    },
  });
}
