import { hostErr, hostOk, isInAppPath, provideCapability } from "@opendesignai/contracts";
import { storageResult } from "../bridge/storage.ts";
import { sessionApi } from "./api.ts";
import { isPendingIntent } from "./intents.ts";
import type { createSession } from "./session.ts";

export function sessionProvider(
  session?: ReturnType<typeof createSession>,
  product?: string,
  recheck?: () => void,
) {
  const configured = session?.configured ?? sessionApi(product, undefined).configured;
  return provideCapability(
    "session@1",
    {
      async getAccount({ refresh }) {
        if (refresh !== undefined && typeof refresh !== "boolean")
          return hostErr("INVALID_PARAMS", "refresh must be a boolean");
        return hostOk(session ? await session.getAccount(refresh) : { state: "unavailable" });
      },
      async reportAuthFailure(failure) {
        const { status, code, message, returnTo } = failure;
        if (
          !Number.isInteger(status) ||
          status < 100 ||
          status > 599 ||
          (code !== undefined && typeof code !== "string") ||
          (message !== undefined && typeof message !== "string") ||
          (returnTo !== undefined && !isInAppPath(returnTo))
        ) {
          return hostErr(
            "INVALID_PARAMS",
            "Expected an HTTP status and an optional in-app return path",
          );
        }
        if (recheck && status === 401 && session?.snapshot().account.state === "signed-in") {
          const account = await session.getAccount(true);
          if (account.state === "signed-in") {
            recheck();
            return hostOk({ handled: true, kind: "auth_required", sessionExpired: true });
          }
          if (account.state === "unavailable")
            return hostOk({ handled: true, kind: "auth_unavailable" });
        }
        return hostOk(session ? await session.reportAuthFailure(failure) : { handled: false });
      },
      savePendingIntent({ intent }) {
        if (!isPendingIntent(intent))
          return hostErr("INVALID_PARAMS", "Expected a pending intent with an in-app return path");
        return storageResult(() => {
          session?.intents.save(intent);
          return null;
        });
      },
      readPendingIntent() {
        return storageResult(() => ({ intent: session?.intents.read()?.intent ?? null }));
      },
      clearPendingIntent() {
        return storageResult(() => {
          session?.intents.clear();
          return null;
        });
      },
    },
    configured ? {} : { status: "degraded", reason: "The account service is not configured" },
  );
}
