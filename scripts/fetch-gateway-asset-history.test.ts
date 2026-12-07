import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

const digest = (id: string) => `sha256:${id.repeat(64)}`;

it("retains the deployed gr-a predecessor independently of the publication window", () => {
  using dir = tempDirectory("gateway-asset-history-");
  const image = "ghcr.io/example/gateway";
  const sha = "0".repeat(40);
  writeFileSync(
    join(dir.path, "gh"),
    `#!/bin/sh
printf '%s\\n' \
  '09 99 1 ${sha} push' \
  '08 80 1 ${sha} workflow_dispatch' \
  '04 70 1 ${sha} push' \
  '05 72 2 ${sha} workflow_dispatch' \
  '03 63 1 ${sha} push' \
  '02 61 1 ${sha} push' \
  '01 60 1 ${sha} workflow_dispatch'
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir.path, "docker"),
    `#!/bin/sh
case "$1" in
  buildx)
    case "$4" in
      *:run-72-1) echo ${digest("a")} ;;
      *:run-70-1) echo ${digest("b")} ;;
      *:run-63-1) echo ${digest("c")} ;;
      *:sha-${sha}) echo ${digest("d")} ;;
      *:run-99-1|*:run-60-1) exit 99 ;;
      *) echo "ERROR: $4: not found" >&2; exit 1 ;;
    esac
    ;;
  pull) printf '%s\\n' "$4" >> pulls ;;
  create) echo container ;;
  cp) printf 'snapshot' > "$3/chunk-12345678.js" ;;
  rm) ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

  execFileSync("/bin/bash", [join(import.meta.dirname, "fetch-gateway-asset-history.sh")], {
    cwd: dir.path,
    env: {
      PATH: `${dir.path}:/usr/bin:/bin`,
      IMAGE: image,
      GITHUB_REPOSITORY: "example/gateway",
      GITHUB_RUN_ID: "99",
      OD_GATEWAY_GRA_PREDECESSOR: digest("f"),
      OD_GATEWAY_GRA_RECOVERY: digest("1"),
      OD_GATEWAY_ASSET_SEEDS: `${digest("e")}\n${digest("a")}`,
    },
  });

  const selected = ["f", "1", "a", "b", "c", "d", "e"];
  expect(readFileSync(join(dir.path, "pulls"), "utf8").trim().split("\n")).toEqual(
    selected.map((id) => `${image}@${digest(id)}`),
  );
  const history = join(dir.path, ".compose/asset-history");
  expect(readdirSync(history).toSorted()).toEqual(selected.map((id) => id.repeat(64)).toSorted());
  expect(readFileSync(join(history, "a".repeat(64), "chunk-12345678.js"), "utf8")).toBe("snapshot");
});
