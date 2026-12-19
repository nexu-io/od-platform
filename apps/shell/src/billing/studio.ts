import { isPlainObject } from "@opendesignai/contracts";
import { studioGame, studioSettings, type StudioApp } from "../../../../registry/studio.ts";
import { requestService, readResponse } from "../service.ts";
import type { SessionView } from "../session/session-types.ts";

const businessKeys = new Set(
  "game id project task chat model template view section tab scene skill mode".split(" "),
);

function returnPage(app: StudioApp) {
  const { origin, pathname, search } = location;
  const binding = studioSettings(app);
  const editor = /^\/studio\/(?:(?:game|motion)\/)?editor\/[\w-]+$/u;
  const allowed =
    pathname === binding.home ||
    (editor.test(pathname) &&
      (pathname.startsWith(binding.home) || pathname.startsWith("/studio/editor/")));
  const back = new URL(allowed ? pathname : binding.home, origin);
  back.searchParams.set("billingReturn", "1");
  const params = new URLSearchParams(search);
  if (allowed)
    for (const [key, value] of params) {
      if (businessKeys.has(key) && params.getAll(key).length === 1 && /^[\w.-]+$/u.test(value))
        back.searchParams.set(key, value);
    }
  if (back.href.length > 512) return new URL(binding.home + "?billingReturn=1", origin).href;
  return back.href;
}

export function billingOwner(view: SessionView) {
  const { account, appUserId, busy, loading, dev } = view;
  if (
    busy ||
    loading ||
    dev ||
    account.state !== "signed-in" ||
    !account.user?.id ||
    !appUserId ||
    !account.workspace?.id ||
    account.workspace.role !== "owner"
  )
    return;
  return JSON.stringify([
    account.user.id,
    appUserId,
    account.workspace.id,
    view.externalWorkspaceId,
  ]);
}

export async function studioCheckout(app: StudioApp, view: SessionView) {
  const { account, appUserId, externalWorkspaceId } = view;
  if (!billingOwner(view) || !appUserId || !account.workspace) return;
  const { services } = studioSettings(app);
  const billingReturnTo = returnPage(app);
  const response = await requestService(services.product + "/account/billing-context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expectedAppUserId: appUserId,
      expectedWorkspaceId: account.workspace.id,
      billingReturnTo,
    }),
  });
  if (response?.status === 404 && response.headers.get("x-od-legacy-billing") === "1") {
    if (response.headers.get("content-type")?.split(";")[0] !== "text/plain") return;
    try {
      if ((await response.text()) !== "404 Not Found") return;
    } catch {
      return undefined;
    }
    const game = app === studioGame.studio;
    if (view.upgradeHandoff === false || !externalWorkspaceId?.trim()) return;
    const params = new URLSearchParams({
      expectedAppUserId: appUserId,
      requireAuth: "1",
      targetPath: game ? "/dashboard?billing=plan" : "/pricing",
      expectedExternalWorkspaceId: externalWorkspaceId,
    });
    return services.auth + "/upgrade-handoff?" + params;
  }
  if (response?.status !== 200) return;
  const value = await readResponse(response);
  if (
    !isPlainObject(value) ||
    value.appUserId !== appUserId ||
    value.workspaceId !== account.workspace.id ||
    typeof value.externalWorkspaceId !== "string" ||
    !value.externalWorkspaceId.trim() ||
    (externalWorkspaceId && value.externalWorkspaceId !== externalWorkspaceId) ||
    typeof value.billingReturnContext !== "string" ||
    !/^[A-Za-z0-9_-]{1,2048}$/u.test(value.billingReturnContext)
  )
    return;
  return (
    "/cloud/dashboard?" +
    new URLSearchParams({
      billing: "plan",
      workspaceId: value.externalWorkspaceId,
      billingReturnContext: value.billingReturnContext,
    })
  );
}
