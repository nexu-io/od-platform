import { isPlainObject } from "@opendesignai/contracts";
import { studioGame, studioMotion } from "../../../../registry/studio.ts";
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
  const common = owner.appUserId ?? current.appUserId;
  if (
    other.account.user &&
    (common && other.appUserId ? common !== other.appUserId : owner.id !== other.account.user.id)
  )
    return "changed";
  const motion = game ? other : current;
  if (motion.account.state === "signed-out") {
    const response = await requestService(studioMotion.serviceBase + "/session", { signal });
    const body = await readResponse(response);
    if (response?.status !== 200 || !isPlainObject(body) || body.state !== "motion_signed_out")
      return "unavailable";
  }
  return "logout_pending";
}
