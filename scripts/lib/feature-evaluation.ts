import { createHash } from "node:crypto";
import type { FeatureTree } from "../../registry/feature-tree-types.ts";
import { isRecord } from "../../registry/motion-delivery.ts";
import { permitsFeatureScope, readFeatureScopes, type VerifiedIdentity } from "./feature-scope.ts";
import { validateFeatureTree } from "./feature-tree.ts";

type Plane = "workbench" | "runtime";
export type Registration = { digest: string; generation: number; plane: Plane };
type Context = {
  environment: string;
  plane: Plane;
  productId: string;
  productEnabled: boolean;
  coarseFlags: Readonly<Record<string, boolean>>;
  capabilities: readonly string[];
  identity?: VerifiedIdentity;
};

function decision(reason: "STATIC" | "DISABLED" | "FLAG_NOT_FOUND" | "ERROR") {
  return { value: reason === "STATIC", reason };
}

export function readSnapshot(bytes: string, registration: Registration, now: number) {
  if (createHash("sha256").update(bytes).digest("hex") !== registration.digest)
    throw new Error("Unregistered snapshot");
  const snapshot: unknown = JSON.parse(bytes);
  if (
    !Number.isFinite(now) ||
    !isRecord(snapshot) ||
    Object.keys(snapshot).some(
      (key) =>
        ![
          "environment",
          "plane",
          "generation",
          "expiresAt",
          "tree",
          "flags",
          "scopes",
          "kills",
        ].includes(key),
    ) ||
    snapshot.environment !== "test" ||
    (registration.plane !== "workbench" && registration.plane !== "runtime") ||
    snapshot.plane !== registration.plane ||
    snapshot.generation !== registration.generation ||
    !Number.isSafeInteger(snapshot.generation) ||
    registration.generation < 1 ||
    typeof snapshot.expiresAt !== "number" ||
    !Number.isSafeInteger(snapshot.expiresAt) ||
    snapshot.expiresAt <= now ||
    !isRecord(snapshot.flags)
  )
    throw new Error("Invalid snapshot");
  validateFeatureTree(snapshot.tree, snapshot.tree, new Date(now).toISOString().slice(0, 10));
  const tree = snapshot.tree as FeatureTree;
  const nodes = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const flags = new Map(Object.entries(snapshot.flags));
  const scopes = readFeatureScopes(snapshot.scopes, registration.plane);
  if ([...scopes.keys()].some((key) => !flags.has(key)))
    throw new Error("Scope without node policy");
  function belongs(id: string) {
    const node = nodes.get(id);
    return node && (node.controlPlane === "group" || node.controlPlane === registration.plane);
  }
  for (const [key, value] of flags) {
    if (!belongs(key) || typeof value !== "boolean") throw new Error("Invalid node policy");
  }
  const killed: unknown = snapshot.kills === undefined ? [] : snapshot.kills;
  if (
    !Array.isArray(killed) ||
    killed.some((id) => typeof id !== "string" || (id !== "*" && !belongs(id)))
  )
    throw new Error("Invalid kill policy");
  const kills = new Set<string>(killed);
  if (kills.size !== killed.length) throw new Error("Duplicate kill target");
  return {
    raw: snapshot,
    belongs,
    nodes,
    flags,
    scopes,
    kills,
    expiresAt: snapshot.expiresAt,
    plane: registration.plane,
  };
}

export function createTestFlagProvider(bytes: string, registration: Registration, now = Date.now) {
  const snapshot = (() => {
    try {
      return readSnapshot(bytes, registration, now());
    } catch {
      return { error: "INVALID_SNAPSHOT" } as const;
    }
  })();
  return {
    resolveBooleanEvaluation(key: string, _defaultValue: boolean, context?: Context) {
      let time: number;
      try {
        time = now();
      } catch {
        return { value: false, reason: "ERROR" };
      }
      if ("error" in snapshot || !Number.isFinite(time) || !(time < snapshot.expiresAt))
        return decision("ERROR");
      if (
        !isRecord(context) ||
        !isRecord(context.coarseFlags) ||
        !Array.isArray(context.capabilities) ||
        snapshot.kills.has("*") ||
        context.environment !== "test" ||
        context.plane !== snapshot.plane ||
        context.productEnabled !== true
      )
        return decision("DISABLED");
      let node = snapshot.nodes.get(key);
      if (!node) return decision("FLAG_NOT_FOUND");
      if (node.controlPlane !== snapshot.plane) return decision("DISABLED");
      while (node) {
        const scope = snapshot.scopes.get(node.nodeId);
        if (
          node.productId !== context.productId ||
          (node.controlPlane !== "group" && node.controlPlane !== snapshot.plane) ||
          snapshot.kills.has(node.nodeId) ||
          snapshot.flags.get(node.nodeId) !== true ||
          (scope
            ? !permitsFeatureScope(node.nodeId, scope, context.identity)
            : node.controlPlane !== "group") ||
          (node.coarseFlagRef !== undefined &&
            (!Object.hasOwn(context.coarseFlags, node.coarseFlagRef) ||
              context.coarseFlags[node.coarseFlagRef] !== true)) ||
          (node.capabilityRef !== undefined && !context.capabilities.includes(node.capabilityRef))
        )
          return decision("DISABLED");
        if (node.parentId === null) return decision("STATIC");
        node = snapshot.nodes.get(node.parentId);
      }
      return decision("ERROR");
    },
  };
}
