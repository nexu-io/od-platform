import { accountState, type sessionApi } from "./api.ts";
import type { createMountedSession, ProjectAccess } from "./mounted-session.ts";
import type { createPreviewHandoff } from "./verified-preview.ts";
import { intentGeneration } from "./sync.ts";
import type { ReadSummary, SessionOptions, SessionView } from "./session-types.ts";

export function sessionReader(
  options: SessionOptions,
  api: ReturnType<typeof sessionApi>,
  mounted: ReturnType<typeof createMountedSession> | undefined,
  preview: ReturnType<typeof createPreviewHandoff> | undefined,
  view: () => SessionView,
  previousProject: () => string | undefined,
): ReadSummary {
  const { storage } = options;
  const read: ReadSummary = async (force, signal, confirmed) => {
    const generation = intentGeneration(storage)?.id;
    const pair = mounted && (await mounted.verify(signal, view().pair === "matched", confirmed));
    if (pair && pair !== "matched") {
      const state = ["game_signed_out", "motion_signed_out", "continue", "retry"].includes(pair)
        ? "signed-out"
        : "unavailable";
      return { ...accountState(state), generation, pair };
    }
    if (signal.aborted) return accountState("unavailable");
    if (!mounted) return { ...(await api.summary(force, signal)), generation };
    const stale = () => mounted.needsInvalidation() || generation !== intentGeneration(storage)?.id;
    const unavailable = { ...accountState("unavailable"), pair: "unavailable" as const };
    if (stale()) return unavailable;
    const project = mounted.project(options.href());
    const offer =
      project && (view().loading || view().pair !== "matched") ? preview?.begin() : undefined;
    const [summary, initialAccess] = await Promise.all([
      api.summary(force, signal),
      mounted.verifyProject(project, signal),
    ]);
    if (signal.aborted || stale()) return unavailable;
    if (initialAccess === "game_signed_out" || initialAccess === "motion_signed_out")
      return { ...accountState("signed-out"), generation, pair: initialAccess };
    if (initialAccess === "account_mismatch" || initialAccess === "workspace_mismatch")
      return { ...unavailable, pair: initialAccess };
    if (summary.account.state !== "signed-in")
      return { ...summary, generation, pair: summary.mismatch ?? "unavailable" };
    const current = mounted.project(options.href());
    let access: ProjectAccess = initialAccess;
    if (project !== current) {
      if (view().loading || view().pair !== "matched" || initialAccess === "unavailable")
        return { ...unavailable, checked: summary.account };
      access = await mounted.verifyProject(current, signal);
      if (signal.aborted || stale() || current !== mounted.project(options.href()))
        return { ...unavailable, checked: summary.account };
    }
    if (access === "game_signed_out" || access === "motion_signed_out")
      return { ...accountState("signed-out"), generation, pair: access };
    if (typeof access !== "string") {
      offer?.(access, summary.account);
      access = "matched";
    }
    if (access !== "matched" && access !== "project_unavailable")
      return { ...unavailable, pair: access, checked: summary.account };
    if (access === "project_unavailable" && current && current === previousProject())
      return { ...summary, generation, pair: "previous_account_project" };
    return { ...summary, generation, pair: access };
  };

  return read;
}
