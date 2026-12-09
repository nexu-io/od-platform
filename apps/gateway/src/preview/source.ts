import { readFile } from "node:fs/promises";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import type { Receipt, Selection, Source } from "./model.ts";

export interface PreviewSource {
  current(selection: Selection): Promise<boolean>;
  trustedRun(receipt: Receipt, source: Source): Promise<boolean>;
}

export function githubPreviewSource(tokenPath: string, fetcher: typeof fetch): PreviewSource {
  async function get(path: string): Promise<Record<string, unknown>> {
    const response = await fetcher(`https://api.github.com/repos/${path}`, {
      headers: {
        Authorization: `Bearer ${(await readFile(tokenPath, "utf8")).trim()}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error("Preview source unavailable");
    const value: unknown = await response.json();
    if (!isRecord(value)) throw new Error("Invalid preview source response");
    return value;
  }
  const pending = new Map<string, Promise<boolean>>();
  async function current(selection: Selection) {
    const pr = await get(`${selection.repo}/pulls/${selection.pr}`);
    return (
      pr.number === selection.pr &&
      pr.state === "open" &&
      !pr.merged &&
      isRecord(pr.head) &&
      pr.head.sha === selection.sha &&
      isRecord(pr.head.repo) &&
      pr.head.repo.full_name === selection.repo &&
      isRecord(pr.base) &&
      isRecord(pr.base.repo) &&
      pr.base.repo.full_name === selection.repo
    );
  }
  return {
    current(selection) {
      const key = `${selection.repo}:${selection.pr}:${selection.sha}`;
      const inflight = pending.get(key);
      if (inflight) return inflight;
      const result = current(selection).finally(() => {
        pending.delete(key);
      });
      pending.set(key, result);
      return result;
    },
    async trustedRun(receipt, source) {
      const run = await get(`${receipt.repo}/actions/runs/${receipt.run}`);
      if (
        run.id !== receipt.run ||
        run.workflow_id !== source.workflowId ||
        run.head_sha !== receipt.sourceSha ||
        run.status !== "completed" ||
        run.conclusion !== "success" ||
        run.head_branch !== "main" ||
        run.event !== "workflow_dispatch" ||
        !isRecord(run.head_repository) ||
        run.head_repository.full_name !== receipt.repo
      )
        return false;
      const artifact = await get(`${receipt.repo}/actions/artifacts/${receipt.artifact}`);
      return (
        artifact.id === receipt.artifact &&
        artifact.expired === false &&
        artifact.digest === `sha256:${receipt.artifactHash}` &&
        isRecord(artifact.workflow_run) &&
        artifact.workflow_run.id === receipt.run &&
        artifact.workflow_run.head_sha === receipt.sourceSha
      );
    },
  };
}
