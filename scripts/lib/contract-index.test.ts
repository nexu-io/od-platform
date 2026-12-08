import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSourceIndex,
  json,
  repositoryFiles,
  repositoryCommit,
  sourceIndexPath,
  sourceSchemaPath,
  verifySourceIndex,
} from "./contract-index.ts";
import { tempDirectory } from "./temp-directory.ts";

const source = "packages/contract/src/index.ts";
const schema = "packages/contract/schema/product.json";
const name = "@example/contract";

function fixture(root: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const write = (file: string, contents: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), contents);
  };
  git("init", "-q");
  write(source, "export const value = 1;\n");
  write(schema, '{"type":"object"}\n');
  write(sourceSchemaPath, readFileSync(sourceSchemaPath, "utf8"));
  write(
    "packages/contract/package.json",
    json({
      name,
      version: "1.0.0",
      publishConfig: { access: "public" },
      exports: { ".": "./dist/index.js" },
    }),
  );
  write(
    "packages/sdk/package.json",
    json({
      name: "@example/sdk",
      version: "1.0.0",
      publishConfig: { access: "public" },
      exports: { ".": "./dist/index.js" },
      dependencies: { [name]: "workspace:*" },
    }),
  );
  const index = buildSourceIndex(repositoryFiles(root));
  write(sourceIndexPath, json(index));
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  return { write, git, index, commit: repositoryCommit(root, "HEAD") };
}

describe("source contract index", () => {
  it("regenerates canonical bytes from the same SHA and tag despite worktree drift", () => {
    using temp = tempDirectory("od-contract-index-");
    const { write, git, commit, index } = fixture(temp.path);
    git("tag", "v1.0.0");
    const fromCommit = json(verifySourceIndex(repositoryFiles(temp.path, commit)));
    write(source, "export const value = 2;\n");
    expect(json(verifySourceIndex(repositoryFiles(temp.path, "v1.0.0")))).toBe(fromCommit);
    expect(fromCommit).toBe(json(index));
    expect(index.producers["@example/sdk"]?.dependencies).toEqual({ [name]: "1.0.0" });
  });

  it("rejects source drift and identifies its producer file", () => {
    using temp = tempDirectory("od-contract-index-");
    const { write } = fixture(temp.path);
    write(source, "export const value = 2;\n");
    expect(() => verifySourceIndex(repositoryFiles(temp.path))).toThrow(source);
  });

  it("rejects stale file keys even if the remaining entries match", () => {
    using temp = tempDirectory("od-contract-index-");
    const { index, write } = fixture(temp.path);
    const stale = "packages/contract/src/removed.ts";
    index.producers[name]!.sources[stale] = "a".repeat(64);
    write(sourceIndexPath, json(index));
    expect(() => verifySourceIndex(repositoryFiles(temp.path))).toThrow(stale);
  });

  it("rejects both a changed product schema and a changed index schema", () => {
    using temp = tempDirectory("od-contract-index-");
    const { write } = fixture(temp.path);
    write(schema, '{"type":"string"}\n');
    expect(() => verifySourceIndex(repositoryFiles(temp.path))).toThrow(schema);
    write(sourceSchemaPath, "{}\n");
    expect(() => verifySourceIndex(repositoryFiles(temp.path))).toThrow(sourceSchemaPath);
  });
});
