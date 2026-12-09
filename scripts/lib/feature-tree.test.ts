import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import schema from "../../registry/feature-tree.schema.json";
import { CAPABILITY_ID_PATTERN } from "../../packages/contracts/src/capability-id.ts";
import type { FeatureNode, FeatureTree } from "../../registry/feature-tree-types.ts";
import { validateFeatureTree } from "./feature-tree.ts";
import { tempDirectory } from "./temp-directory.ts";

const today = "2027-01-31";
const ids = ["example", "example.save", "example.persist", "example.get"] as const;
function fixture(): FeatureTree {
  const kinds = ["product", "capability", "feature", "subfeature"] as const;
  return {
    schemaVersion: 1,
    parentDeny: "deny-descendants",
    tombstones: [],
    nodes: ids.map((nodeId, i) => ({
      nodeId,
      productId: "example",
      parentId: ids[i - 1] ?? null,
      kind: kinds[i]!,
      name: nodeId,
      controlPlane: i < 2 ? "group" : "runtime",
      ...(i === 1 ? { capabilityRef: "cloudSave@1" as const } : {}),
      owner: "fixture-team",
      cardRef: "plane:00000000-0000-4000-8000-000000000001",
      reviewAt: today,
      status: "development",
    })),
  };
}

const empty = { ...fixture(), nodes: [] };

it("accepts an empty registry and a four-level metadata tree without configuring live flags", () => {
  expect(validateFeatureTree(empty, empty, today)).toEqual([]);
  expect(validateFeatureTree(fixture(), empty, today)).toEqual([]);
  expect(schema.$defs.node.properties.capabilityRef.pattern).toBe(CAPABILITY_ID_PATTERN);
});

it.each([
  ["missing owner", { owner: undefined }, "Invalid feature tree"],
  ["blank owner", { owner: " " }, "Invalid feature tree"],
  ["unknown card reference", { cardRef: "fixture:1" }, "Invalid feature tree"],
  ["missing review and cleanup", { reviewAt: undefined }, "Invalid feature tree"],
  ["invalid leap day", { reviewAt: "2027-02-29" }, "invalid UTC date"],
  ["non-UTC date", { reviewAt: "2027-02-01T00:00:00+08:00" }, "Invalid feature tree"],
  ["expired", { cleanupAt: "2027-01-30" }, "expired date"],
  ["unknown parent", { parentId: "missing" }, "invalid parent"],
  ["orphan", { parentId: null }, "invalid parent"],
  ["cross-product parent", { productId: "another" }, "invalid parent"],
  ["cycle", { parentId: "example.get" }, "invalid parent"],
  ["duplicate", { nodeId: "example.persist" }, "Duplicate nodeId"],
  ["group leaf", { controlPlane: "group" }, "group must have children"],
  ["unknown kind", { kind: "unknown" }, "Invalid feature tree"],
  ["live flag", { enabled: true }, "Invalid feature tree"],
  ["unversioned capability", { capabilityRef: "cloudSave" }, "Invalid feature tree"],
])("rejects %s", (_, patch, reason) => {
  const tree = fixture();
  Object.assign(tree.nodes[3]!, patch);
  expect(() => validateFeatureTree(tree, empty, today)).toThrow(reason);
});

it("requires parents to deny every descendant; child status cannot override the declaration", () => {
  const tree = fixture();
  tree.nodes[3]!.status = "full";
  expect(validateFeatureTree(tree, empty, today)).toEqual([]);
  expect(() => validateFeatureTree({ ...tree, parentDeny: "child-wins" }, empty, today)).toThrow(
    "Invalid feature tree",
  );
});

it("rejects redefining legacy capabilities, but accepts dependency references on new features", () => {
  const tree = fixture();
  tree.nodes[1]!.capabilityRef = "session@1";
  expect(() => validateFeatureTree(tree, empty, today)).toThrow("new exact major");
  delete tree.nodes[1]!.capabilityRef;
  tree.nodes[2]!.capabilityRef = "storage@1";
  expect(validateFeatureTree(tree, empty, today)).toEqual([]);
});

it("warns on unchanged overdue nodes, rejects changes until reviewed", () => {
  const tree = fixture();
  expect(validateFeatureTree(tree, tree, "2027-02-01")).toHaveLength(4);
  expect(() => validateFeatureTree(tree, empty, "")).toThrow("today: invalid UTC date");
  expect(() => validateFeatureTree(tree, empty, "2027-02-01")).toThrow("expired date");
  const renamed = fixture();
  renamed.nodes[3]!.name = "Read";
  expect(() => validateFeatureTree(renamed, tree, "2027-02-01")).toThrow("expired date");
});

it("preserves stable IDs across rename and reparenting within a product", () => {
  const before = fixture();
  const second: FeatureNode = { ...before.nodes[2]!, nodeId: "example.read", name: "Read" };
  before.nodes.push(second);
  const after = structuredClone(before);
  Object.assign(after.nodes[3]!, { name: "Fetch", parentId: second.nodeId });
  expect(validateFeatureTree(after, before, today)).toEqual([]);
  after.nodes[1]!.capabilityRef = "different@1";
  expect(() => validateFeatureTree(after, before, today)).toThrow("node identity changed");
  after.nodes[1]!.capabilityRef = "cloudSave@1";
  after.nodes[3]!.nodeId = "example.fetch";
  expect(() => validateFeatureTree(after, before, today)).toThrow("retire before removing");
});

it("requires retirement and permanent tombstones", () => {
  const before = fixture();
  const after = structuredClone(before);
  after.nodes.pop();
  after.tombstones.push("example.get");
  expect(() => validateFeatureTree(after, before, today)).toThrow("retire before removing");
  before.nodes[3]!.status = "retiring";
  expect(() => validateFeatureTree(fixture(), before, today)).toThrow("retirement is permanent");
  expect(() => validateFeatureTree({ ...empty, tombstones: ["unknown"] }, empty, today)).toThrow(
    "unknown tombstone",
  );
  expect(validateFeatureTree(after, before, today)).toEqual([]);
  expect(() => validateFeatureTree({ ...after, tombstones: [] }, after, today)).toThrow(
    "permanent tombstone",
  );
  expect(() => validateFeatureTree(before, after, today)).toThrow("permanent tombstone");
  expect(() =>
    validateFeatureTree({ ...before, tombstones: after.tombstones }, after, today),
  ).toThrow("tombstoned ID");
});

it("checks the committed CI tree against its base and surfaces overdue nodes in step summary", () => {
  using temp = tempDirectory("od-feature-tree-");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: temp.path, encoding: "utf8" });
  git("init", "-q");
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD").trim();
  };
  const initial = commit();
  const entry = fileURLToPath(new URL("../check-feature-tree.ts", import.meta.url));
  const summary = join(temp.path, "summary.md");
  const run = (base?: string) =>
    spawnSync(process.execPath, [entry], {
      cwd: temp.path,
      encoding: "utf8",
      env: { CI: "true", GITHUB_STEP_SUMMARY: summary, ...(base && { HARNESS_BASE_REF: base }) },
    });
  const tree = fixture();
  for (const node of tree.nodes) node.reviewAt = "2000-01-01";
  mkdirSync(join(temp.path, "registry"));
  const file = join(temp.path, "registry/feature-tree.json");
  const write = () => writeFileSync(file, JSON.stringify(tree));
  write();
  const registered = commit();
  expect(run(initial).status).toBe(1);
  expect(run(registered).status).toBe(0);
  expect(readFileSync(summary, "utf8")).toContain("example.get: overdue 2000-01-01");
  expect(run().stderr).toContain("Missing HARNESS_BASE_REF");
  expect(run("nonexistent").status).toBe(1);
  tree.nodes[3]!.name = "Changed";
  write();
  commit();
  expect(run(registered).stderr).toContain("expired date");
});
