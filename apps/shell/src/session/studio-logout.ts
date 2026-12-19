import { isPlainObject } from "@opendesignai/contracts";
import type { ShellStorage } from "../storage/preference.ts";
import { shellFetch } from "@opendesignai/shell-sdk";
import providers from "../../../../registry/studio-redirect.json" with { type: "json" };
import {
  expectedAccount,
  studioLogoutPath,
  studioTestOrigin,
  studioGame,
  studioMotion,
} from "../../../../registry/studio.ts";
import { readResponse, requestService } from "../service.ts";
import { sessionApi, type AccountSummary } from "./api.ts";

export function logoutOwner({ account, appUserId }: AccountSummary) {
  if (!account.user) return;
  return appUserId ? JSON.stringify({ id: account.user.id, appUserId }) : account.user.id;
}

function parseOwner(raw: string) {
  if (raw.startsWith("{")) {
    try {
      const value: unknown = JSON.parse(raw);
      if (
        isPlainObject(value) &&
        typeof value.id === "string" &&
        typeof value.appUserId === "string"
      )
        return { id: value.id, appUserId: value.appUserId };
    } catch {
      // fail-open: legacy Game locks contain an unencoded product user ID.
    }
  }
  return { id: raw, appUserId: undefined };
}

const probe = (app: typeof studioGame, signal: AbortSignal) =>
  sessionApi(app.services.product, app.services.auth).summary(true, signal);

export async function reviewStudioLogout(raw: string, signal: AbortSignal, game?: AccountSummary) {
  const owner = parseOwner(raw);
  const current = game ?? (await probe(studioMotion, signal));
  if (signal.aborted || current.account.state === "unavailable") return "unavailable";
  if (current.account.user && current.account.user.id !== owner.id) return "changed";
  if (owner.appUserId && current.appUserId && owner.appUserId !== current.appUserId)
    return "changed";
  const other = await probe(game ? studioMotion : studioGame, signal);
  if (signal.aborted || other.account.state === "unavailable") return "unavailable";
  if (other.account.user) {
    const common = owner.appUserId ?? current.appUserId;
    if (!common || !other.appUserId) return "unavailable";
    if (common !== other.appUserId) return "changed";
  }
  const motion = game ? other : current;
  if (motion.account.state === "signed-out") {
    const response = await requestService(studioMotion.serviceBase + "/session", { signal });
    const body = await readResponse(response);
    if (response?.status !== 200 || !isPlainObject(body) || body.state !== "motion_signed_out")
      return "unavailable";
  }
  return "logout_pending";
}

export const logoutFailure =
  "You may still be signed in on the main site. Please retry signing out.";

const targetKey = "auth.studio-logout-target";

async function accountRequest(path: "resolve" | "revoke", signal: AbortSignal, body?: object) {
  const provider = studioTestOrigin(location.origin) ? providers.sm : providers.prod;
  const response = await shellFetch(
    new URL("api/auth/account/" + path, provider.amrApiOrigin).href,
    {
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    },
  );
  if (response.status !== 200) return;
  const value = await readResponse(response);
  if (isPlainObject(value)) return value;
}

export async function matchesCloudAccount(appUserId: string | undefined, signal: AbortSignal) {
  if (!appUserId) return false;
  const current = (await accountRequest("resolve", signal).catch(() => ({ current: null })))
    ?.current;
  return isPlainObject(current) && current.appUserId === appUserId;
}

export async function logoutStudio(
  raw: string | undefined,
  storage: ShellStorage,
  shared: boolean,
  retry: boolean,
  signal: AbortSignal,
) {
  const expectedAppUserId = raw && parseOwner(raw).appUserId;
  if (!expectedAppUserId) return null;
  try {
    const area = shared ? "local" : "session";
    const previous = storage.get(targetKey, area);
    if (retry && !previous) return new Response(null, { status: 409 });
    const current = (await accountRequest("resolve", signal))?.current;
    if (
      signal.aborted ||
      (current !== null &&
        (!isPlainObject(current) ||
          current.appUserId !== expectedAppUserId ||
          typeof current.sessionId !== "string" ||
          !current.sessionId))
    )
      return null;
    const saved: unknown = previous && JSON.parse(previous);
    if (previous && (!isPlainObject(saved) || saved.expectedAppUserId !== expectedAppUserId))
      return null;
    const target = {
      expectedAppUserId,
      expectedSessionId:
        current?.sessionId ?? (isPlainObject(saved) ? saved.expectedSessionId : null),
    };
    const pinned = JSON.stringify(target);
    if (previous && previous !== pinned && current) return null;
    if (!previous) storage.set(targetKey, pinned, area);
    let failed = false;
    for (const app of [studioGame, studioMotion]) {
      if (signal.aborted) return null;
      const response = await requestService(app.services.auth + studioLogoutPath, {
        method: "POST",
        headers: { [expectedAccount]: encodeURIComponent(expectedAppUserId) },
        signal,
      });
      const body = await readResponse(response);
      if (response?.status !== 200 || !isPlainObject(body) || body.ok !== true) failed = true;
    }
    if (failed || signal.aborted) return null;
    if (
      target.expectedSessionId &&
      (await accountRequest("revoke", signal, target))?.success !== true
    )
      return null;
    if (
      signal.aborted ||
      (await accountRequest("resolve", signal))?.current !== null ||
      signal.aborted
    )
      return null;
    if (!shared) storage.remove(targetKey, area);
    return Response.json({ ok: true });
  } catch {
    // fail-open: the caller retains the logout lock and offers a manual retry.
    return null;
  }
}

export function clearLogoutTarget(storage: ShellStorage, shared = false) {
  storage.remove(targetKey, shared ? "local" : "session");
}
