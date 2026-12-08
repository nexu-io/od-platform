import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readTemporaryRegistry, type TemporaryItem } from "../registry/temporary-schema.ts";
import { checkTemporary, overridePatterns, temporaryRegistry } from "./lib/temporary-check.ts";

const item: TemporaryItem = {
  id: "bridge-rollout",
  kind: "expand",
  owner: "platform",
  introducedBy: "#100",
  introducedOn: "2026-10-01",
  files: ["src/bridge.ts"],
  exit: "Remove the bridge after cutover",
  removeBy: "2026-11-15",
};

type Input = Parameters<typeof checkTemporary>[0];

function check(options: Partial<Input> = {}) {
  return checkTemporary({
    items: [item],
    previous: [item],
    files: new Set(["src/bridge.ts", "docs/guide.md", "src/other.ts"]),
    changed: new Set(["docs/guide.md"]),
    full: false,
    today: "2026-11-15",
    overrides: [],
    read: () => "",
    ...options,
  });
}

describe("FF-10 scope", () => {
  it("does not gate an unrelated PR on another owner's expiry", () => {
    expect(check()).toEqual({ applicable: false, problems: [] });
    expect(check({ changed: new Set(["src/other.ts"]) })).toEqual({
      applicable: false,
      problems: [],
    });
  });

  it("checks the expiry on the UTC due date if the registered file changes", () => {
    const result = check({ changed: new Set(item.files) });
    expect(result.applicable).toBe(true);
    expect(result.problems).toEqual([
      expect.stringContaining("bridge-rollout expired on 2026-11-15"),
    ]);
    expect(check({ changed: new Set(item.files), today: "2026-11-14" }).problems).toEqual([]);
  });

  it("checks untouched items during a full audit", () => {
    expect(check({ full: true }).problems).toEqual([expect.stringContaining("expired")]);
  });

  it("checks updated items but not unrelated unchanged entries", () => {
    const other: TemporaryItem = {
      ...item,
      id: "new-rollout",
      files: ["src/other.ts"],
      introducedOn: "2026-11-14",
      removeBy: "2026-12-01",
    };
    expect(check({ items: [item, other], changed: new Set([temporaryRegistry]) })).toEqual({
      applicable: true,
      problems: [],
    });
  });

  it("rejects an introduction date in the future", () => {
    const future = { ...item, introducedOn: "2026-11-16", removeBy: "2026-12-01" };
    expect(check({ items: [future], previous: [] }).problems).toEqual([
      expect.stringContaining("future introducedOn"),
    ]);
  });

  it("rejects a deleted registered file", () => {
    expect(
      check({ files: new Set(), changed: new Set(item.files), today: "2026-11-14" }).problems,
    ).toEqual([expect.stringContaining("references missing file src/bridge.ts")]);
  });

  it("rejects exact and glob overrides that no longer match a file", () => {
    const result = check({
      overrides: ["src/bridge.ts", "src/old/**", "*.ts"],
      changed: new Set(["src/bridge.ts", "src/old/last.ts"]),
      files: new Set(["src/other.ts"]),
      items: [],
      previous: [],
    });
    expect(result.problems).toEqual([
      expect.stringContaining("matches no repository file: src/bridge.ts"),
      expect.stringContaining("matches no repository file: src/old/**"),
    ]);
  });

  it("rejects unregistered code markers, including a marker registered against a different file", () => {
    for (const id of ["missing-id", item.id, ""]) {
      const result = check({
        changed: new Set(["src/other.ts"]),
        read: () => `// @temporary ${id}\nconst enabled = true;`,
      });
      expect(result.applicable).toBe(true);
      expect(result.problems).toEqual([expect.stringContaining("src/other.ts:1: unregistered")]);
    }
  });

  it("accepts a marker whose live registry entry names the source file", () => {
    expect(
      check({
        today: "2026-11-14",
        changed: new Set(item.files),
        read: () => `// @temporary ${item.id}`,
      }),
    ).toEqual({ applicable: true, problems: [] });
  });

  it("recognizes a compact comment terminator and nested Dockerfiles", () => {
    const files = ["src/index.html", "nested/Dockerfile"];
    const marked = { ...item, files };
    expect(
      check({
        items: [marked],
        previous: [marked],
        files: new Set(files),
        changed: new Set(files),
        today: "2026-11-14",
        read: (file) =>
          file.endsWith(".html")
            ? "<!-- @temporary bridge-rollout-->"
            : "# @temporary bridge-rollout",
      }),
    ).toEqual({ applicable: true, problems: [] });
  });

  it("checks standalone JSX-wrapped markers", () => {
    const file = "src/other.tsx";
    const options = {
      files: new Set([file]),
      changed: new Set([file]),
      today: "2026-11-14",
      read: () => "{/* @temporary bridge-rollout */}",
    };
    expect(check(options).problems).toEqual([
      expect.stringContaining("src/other.tsx:1: unregistered"),
    ]);
    const registered = { ...item, files: [file] };
    expect(check({ ...options, items: [registered], previous: [registered] })).toEqual({
      applicable: true,
      problems: [],
    });
  });

  it("detects a marker left behind when the registered file list shrinks", () => {
    const before = { ...item, files: ["src/bridge.ts", "src/other.ts"] };
    expect(
      check({
        items: [item],
        previous: [before],
        changed: new Set([temporaryRegistry]),
        today: "2026-11-14",
        read: (file) => (file === "src/other.ts" ? "// @temporary bridge-rollout" : ""),
      }).problems,
    ).toEqual([expect.stringContaining("src/other.ts:1: unregistered")]);
  });

  it("detects a marker left behind when its registry item is removed", () => {
    const old = { ...item, files: ["src/bridge.ts", "src/other.ts"] };
    expect(
      check({
        items: [],
        previous: [old],
        changed: new Set([temporaryRegistry, "src/bridge.ts"]),
        read: (file) => (file === "src/other.ts" ? "// @temporary bridge-rollout" : ""),
      }).problems,
    ).toEqual([expect.stringContaining("src/other.ts:1: unregistered")]);
  });

  it("rejects removing the inventory entry alone", () => {
    expect(check({ items: [], changed: new Set([temporaryRegistry]) }).problems).toEqual([
      expect.stringContaining("removed without changing any registered file"),
    ]);
  });

  it("requires a fresh extension reason and preserves the introduction date", () => {
    const after = { ...item, removeBy: "2026-12-01", introducedOn: "2026-10-02" };
    expect(check({ items: [after] }).problems).toEqual([
      expect.stringContaining("introducedOn must not change"),
      expect.stringContaining("extension requires a new extensionReason"),
    ]);
    expect(
      check({
        items: [
          { ...after, introducedOn: item.introducedOn, extensionReason: "#101: rollout delayed" },
        ],
      }).problems,
    ).toEqual([]);
  });

  it("requires a substantively new reason for a second extension", () => {
    const old = { ...item, removeBy: "2026-12-01", extensionReason: "rollout delayed" };
    const extended = { ...old, removeBy: "2026-12-02", extensionReason: " rollout delayed " };
    expect(check({ previous: [old], items: [extended] }).problems).toEqual([
      expect.stringContaining("extension requires a new extensionReason"),
    ]);
  });
});

describe("temporary registry schema", () => {
  it("validates the required fields, dates, file scope and 45-day deadline", () => {
    expect(readTemporaryRegistry({ items: [item] })).toEqual([item]);
    for (const patch of [
      { owner: "" },
      { exit: "" },
      { kind: "unknown" },
      { introducedBy: "" },
      { removeBy: "2026-11-31" },
      { removeBy: "2026-11-16" },
      { removeBy: "2026-10-01" },
      { files: ["../outside.ts"] },
      { files: ["src/*.ts"] },
      { files: [] },
      { accidentalField: true },
    ]) {
      expect(() => readTemporaryRegistry({ items: [{ ...item, ...patch }] })).toThrow(
        "temporary.json",
      );
    }
    expect(() => readTemporaryRegistry({ items: [item, item] })).toThrow("duplicate");
    expect(overridePatterns({ overrides: [{ files: ["src/**"] }] })).toEqual(["src/**"]);
    expect(overridePatterns({})).toEqual([]);
    expect(() => overridePatterns({ overrides: [{ files: [42] }] })).toThrow("invalid");
  });
});

const entry = fileURLToPath(new URL("./check-temporary.ts", import.meta.url));

function inRepo(run: (repo: string, git: (...args: string[]) => string, base: string) => void) {
  const repo = mkdtempSync(join(tmpdir(), "od-ff10-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "FF-10 Test");
    git("config", "user.email", "ff10@example.invalid");
    git("config", "commit.gpgsign", "false");
    mkdirSync(join(repo, "registry"));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, temporaryRegistry), JSON.stringify({ items: [item] }));
    writeFileSync(join(repo, ".oxlintrc.json"), JSON.stringify({ overrides: [] }));
    writeFileSync(join(repo, item.files[0]!), "export const value = 1;\n");
    git("add", ".");
    git("commit", "-qm", "base");
    run(repo, git, git("rev-parse", "HEAD"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function ci(repo: string, base?: string, args: string[] = []) {
  return spawnSync(process.execPath, [entry, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      CI: "true",
      GITHUB_STEP_SUMMARY: join(repo, "summary.txt"),
      ...(base && { HARNESS_BASE_REF: base }),
    },
  });
}

it("uses the actual CI base/head diff and returns not applicable for unrelated commits", () => {
  inRepo((repo, git, base) => {
    writeFileSync(join(repo, "README.md"), "unrelated\n");
    git("add", ".");
    git("commit", "-qm", "docs");
    const unrelated = ci(repo, base);
    expect(unrelated.status).toBe(0);
    expect(unrelated.stdout).toContain("not applicable");
    expect(readFileSync(join(repo, "summary.txt"), "utf8")).toContain("not applicable");
    writeFileSync(join(repo, item.files[0]!), "dirty checkout");
    expect(ci(repo, base).stderr).toContain("tracked working tree differs from HEAD");
    git("restore", item.files[0]!);
    expect(ci(repo, "invalid-base", ["--all"]).stderr).toContain("expired");
    expect(ci(repo, base, ["--al"]).stderr).toContain("Usage:");

    writeFileSync(join(repo, "src/new.ts"), "// @temporary missing\n");
    git("add", "src/new.ts");
    git("commit", "-qm", "new temporary source");
    const unregistered = ci(repo, base);
    expect(unregistered.status).toBe(1);
    expect(unregistered.stderr).toContain("unregistered");

    git("rm", "src/new.ts");
    git("commit", "-qm", "remove marker");
    git("mv", item.files[0]!, "src/renamed.ts");
    git("commit", "-qm", "rename bridge");
    const deleted = ci(repo, base);
    expect(deleted.status).toBe(1);
    expect(deleted.stderr).toContain("references missing file");
    expect(ci(repo).stderr).toContain("requires the trusted HARNESS_BASE_REF");
    expect(ci(repo, "nonexistent").status).toBe(1);
  });
});
