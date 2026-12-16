import type { SessionAccount } from "@opendesignai/contracts";
import type { HistoryCoordinator } from "../routing/history.ts";

export type ProjectPreview = {
  projectId: string;
  body: Record<string, unknown>;
  verifiedAt: number;
};

type Scope = { generation: string; accountId: string; workspaceId: string };

type MotionPreviewContext = {
  getPreviewScope(): Scope | undefined;
  takeVerifiedPreview(projectId: string): (Scope & ProjectPreview) | undefined;
};

const lifetime = 5_000;

export function createPreviewHandoff(
  history: Pick<HistoryCoordinator, "subscribe">,
  project: () => string | undefined,
  stamp: () => string | undefined,
  account: () => SessionAccount | undefined,
) {
  let pending: ProjectPreview | undefined;
  let binding: ReturnType<typeof bindPreview> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation: string | undefined;
  let current = project();
  const unsubscribe = history.subscribe(() => {
    const next = project();
    if (next !== current) clear();
    current = next;
  });

  function clear() {
    generation = undefined;
    pending = undefined;
    binding = undefined;
    clearTimeout(timer);
  }

  function bindPreview(scope: Scope, expected: string) {
    const dispose = () => {
      if (scope.generation === generation) clear();
    };
    function getPreviewScope() {
      if (scope.generation !== generation) return;
      const live = account();
      if (
        live?.state !== "signed-in" ||
        live.user?.id !== scope.accountId ||
        live.workspace?.id !== scope.workspaceId ||
        stamp() !== expected
      ) {
        dispose();
        return;
      }
      return { ...scope };
    }
    function takeVerifiedPreview(projectId: string) {
      if (scope.generation !== generation || !pending) return;
      const preview = pending;
      pending = undefined;
      const live = getPreviewScope();
      const age = Date.now() - preview.verifiedAt;
      if (
        !live ||
        age < 0 ||
        age > lifetime ||
        projectId !== preview.projectId ||
        project() !== projectId
      )
        return;
      return { ...live, ...preview };
    }
    const context: MotionPreviewContext = { getPreviewScope, takeVerifiedPreview };
    return { context, dispose };
  }

  function begin() {
    const expected = stamp();
    const version = crypto.randomUUID?.();
    if (!expected || !version) return;
    generation = version;
    return (preview: ProjectPreview, verified: SessionAccount) => {
      const accountId = verified.user?.id;
      const workspaceId = verified.workspace?.id;
      const age = Date.now() - preview.verifiedAt;
      if (
        !accountId ||
        !workspaceId ||
        version !== generation ||
        stamp() !== expected ||
        age < 0 ||
        age > lifetime ||
        preview.projectId !== project()
      )
        return;
      pending = preview;
      binding = bindPreview({ generation: version, accountId, workspaceId }, expected);
      timer = setTimeout(clear, lifetime - age);
    };
  }

  return {
    begin,
    clear,
    bind() {
      const claim = binding;
      binding = undefined;
      return claim?.context.getPreviewScope() ? claim : undefined;
    },
    dispose() {
      clear();
      unsubscribe();
    },
  };
}
