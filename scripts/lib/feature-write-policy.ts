import { createHash } from "node:crypto";
import { isRecord } from "../../registry/motion-delivery.ts";
import {
  changeLevel,
  doesNotExpand,
  readChangeRequest,
  strictlyReduces,
} from "./feature-change.ts";
import { readSnapshot, type Registration } from "../../registry/feature-evaluation.ts";

type Target = { plane: Registration["plane"]; product: string; level: number };
type Approval = { actor: string; approver: string; beforeDigest: string; requestDigest: string };
export type FeatureWritePolicy = {
  revision: string;
  can: (actor: string, target: Target, role: "edit" | "approve") => boolean;
  guard: (actor: string, target: Target) => string | undefined;
  approval: (ref: string) => Approval | undefined;
};
function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function antecedent(current: ReturnType<typeof readSnapshot>, parent: string, child: string) {
  if (parent === "*") return true;
  for (let id: string | null = child; id; id = current.nodes.get(id)?.parentId ?? null)
    if (id === parent) return true;
  return false;
}

export function authorizeTestChange(
  bytes: string,
  registration: Registration,
  policy: FeatureWritePolicy,
  actor: string,
  proposal: unknown,
  time: number,
) {
  const { digest, generation, plane } = registration;
  const { revision, can, guard, approval: approvalFor } = policy;
  const { request, digest: requestDigest } = readChangeRequest(proposal);
  const current = readSnapshot(bytes, { digest, generation, plane }, time);
  const { belongs, nodes, flags, scopes, kills, raw } = current;
  const { nodeId, field, value, approvalRef } = request;
  const level = changeLevel(nodeId, field);
  const product = level === 0 ? "*" : nodes.get(nodeId)?.productId;
  if (!product || (level !== 0 && !belongs(nodeId)) || (level === 3 && plane !== "runtime"))
    throw new Error("unknown scope");
  if (request.expectedGeneration !== generation) throw new Error("generation conflict");
  if (
    request.policyRevision !== revision ||
    !identifier(actor) ||
    request.deliveries.some(
      (delivery) => !belongs(delivery.nodeId) || !antecedent(current, nodeId, delivery.nodeId),
    )
  )
    throw new Error("invalid request");
  const target = Object.freeze({ plane, product, level });
  const scope = scopes.get(nodeId);
  if (level >= 2 && !scope) throw new Error("missing scope");
  if (scope && request.rolloutId !== scope.rolloutId) throw new Error("wrong rollout");
  const old =
    field === "flag"
      ? flags.get(nodeId)
      : field === "kill"
        ? kills.has(nodeId)
        : scope?.[field as keyof typeof scope];
  const guardRef = guard(actor, target);
  if (guardRef !== undefined) {
    if (guardRef !== approvalRef || !strictlyReduces(field, old, value))
      throw new Error("guard may only reduce");
  } else {
    const approval = approvalFor(approvalRef);
    if (
      can(actor, target, "edit") !== true ||
      !isRecord(approval) ||
      !identifier(approval.approver) ||
      approval.actor !== actor ||
      approval.approver === actor ||
      guard(approval.approver, target) !== undefined ||
      approval.beforeDigest !== digest ||
      approval.requestDigest !== requestDigest ||
      can(approval.approver, target, "approve") !== true
    )
      throw new Error("missing approval");
  }
  if (!doesNotExpand(field, old, value)) {
    const today = new Date(time).toISOString().slice(0, 10);
    for (const node of nodes.values())
      if (
        (antecedent(current, node.nodeId, nodeId) ||
          (belongs(node.nodeId) && antecedent(current, nodeId, node.nodeId))) &&
        (node.status === "retiring" ||
          [node.reviewAt, node.cleanupAt].some((date) => date !== undefined && date < today))
      )
        throw new Error("lifecycle prohibits expansion");
  }
  if (field === "flag") flags.set(nodeId, value);
  else if (field === "kill") {
    if (value === true) kills.add(nodeId);
    else kills.delete(nodeId);
  } else scopes.set(nodeId, { ...scope!, [field]: value });
  const nextBytes = JSON.stringify({
    ...raw,
    generation: generation + 1,
    flags: Object.fromEntries(flags),
    scopes: Object.fromEntries(scopes),
    kills: [...kills],
  });
  const next = {
    plane,
    generation: generation + 1,
    digest: createHash("sha256").update(nextBytes).digest("hex"),
  };
  readSnapshot(nextBytes, next, time);
  return { bytes: nextBytes, registration: next, requestDigest };
}
