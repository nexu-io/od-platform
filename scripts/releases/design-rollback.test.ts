import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createGateway } from "../../apps/gateway/src/app.ts";
import { digest as sha256 } from "../../apps/gateway/src/motion-metadata.ts";
import { designReceiptFixture } from "../lib/design-gateway-fixture.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { host } from "../lib/motion-release-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const previous = "sha256:22967222cb664ea20daaa0194ed789fddd482010408b569dba4cdfb80cd3d98d";
const image = "sha256:" + "d".repeat(64);
const repo = "ghcr.io/nexu-io/od-platform-gateway@";
const builder = "a".repeat(40);
const asset = "assets/shared-12345678.js";

async function fixture(root: string) {
  const shell = join(root, "shell");
  const old = join(root, "old");
  const output = join(root, "output");
  await host(shell, "19.2.10");
  await host(old, "19.2.9", undefined, "old-12345678.js");
  writeFileSync(join(old, "index.html"), "previous");
  writeFileSync(join(old, ".od-startup.json"), "{}");
  designReceiptFixture(shell, root, image);
  writeFileSync(
    join(root, "gh"),
    `#!/usr/bin/env bash
set -euo pipefail
case "$3" in
  */shell.tar)
    [[ "$FAULT" != unsigned ]] || { echo "unsigned archive" >&2; exit 1; }
    echo "$3" > "$ROOT/verified" ;;
  "oci://$PREVIOUS")
    [[ "$FAULT" != untrusted ]] || { echo "unsigned previous image" >&2; exit 1; }
    export FIXTURE_SIGNER=gateway-release FIXTURE_REF=refs/heads/main
    export FIXTURE_SOURCE=24b764c983782d86e88ee917c2e1c54438e94c27
    if [[ "$FAULT" == swap ]]; then printf modified >> "$(cat "$ROOT/verified")"; fi ;;
  "oci://$CURRENT"|*/image.txt|*/test-only.json) ;;
  *) exit 1 ;;
esac
echo "$3" >> "$ROOT/subjects"
exec "$VERIFY" "$@"
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(root, "docker"),
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  image)
    [[ "$3" == "$PREVIOUS" ]]
    if [[ "$FAULT" == wrong ]]; then PREVIOUS=$CURRENT; fi
    printf '{"Id":"local","RepoDigests":["%s"]}' "$PREVIOUS" ;;
  create)
    [[ "$*" == "create --network none --pull=never $PREVIOUS" ]]
    echo fixture ;;
  container)
    [[ "$3" == fixture ]]
    echo "local $PREVIOUS" ;;
  cp)
    [[ "$2" == fixture:/app/shell ]]
    cp -R "$ROOT/old" "$3" ;;
  rm) [[ "$2" == fixture ]] ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  function run(fault = "", digest = previous) {
    return spawnSync(
      process.execPath,
      ["scripts/check-design-shell.ts", "--rollback", builder, "42.1", image, root, digest, output],
      {
        encoding: "utf8",
        env: {
          PATH: root + ":/usr/bin:/bin",
          ROOT: root,
          FAULT: fault,
          PREVIOUS: repo + previous,
          CURRENT: repo + image,
          VERIFY: resolve("scripts/fixtures/attestation/gh"),
          FIXTURE_SIGNER: "site-merge-gateway",
          FIXTURE_SOURCE: builder,
          FIXTURE_REF: "refs/heads/feat/design-gateway",
        },
      },
    );
  }
  return { run, shell, old, output };
}

it.each([
  ["unsigned", "unsigned archive"],
  ["swap", "Subject changed during verification"],
  ["untrusted", "unsigned previous image"],
  ["wrong", "Unexpected previous image digest"],
])("rejects a %s rollback input without publishing a directory", async (fault, message) => {
  using dir = tempDirectory("design-rollback-");
  const { run, output } = await fixture(dir.path);
  const result = run(fault);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(message);
  expect(existsSync(output)).toBe(false);
});

it("requires the approved previous digest and rejects conflicting hashes", async () => {
  using dir = tempDirectory("design-rollback-");
  const { run, old, output } = await fixture(dir.path);
  expect(run("", image).stderr).toContain("Unexpected rollback digest");
  writeFileSync(join(old, asset), "different");
  expect(run().stderr).toContain("Conflicting rollback asset");
  expect(existsSync(output)).toBe(false);
});

it("adds only verified hashes to the extracted image and preserves previous entry points", async () => {
  using dir = tempDirectory("design-rollback-");
  const { run, old, shell, output } = await fixture(dir.path);
  const result = run();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  const subjects = readFileSync(join(dir.path, "subjects"), "utf8").trim().split("\n");
  expect(subjects).toEqual([
    expect.stringMatching(/\/test-only\.json$/),
    expect.stringMatching(/\/image\.txt$/),
    expect.stringMatching(/\/shell\.tar$/),
    "oci://" + repo + image,
    "oci://" + repo + previous,
  ]);
  for (const name of [
    "index.html",
    ".od-startup.json",
    ".od-motion-host.json",
    "assets/old-12345678.js",
  ])
    expect(fileSha256(join(output, name))).toBe(fileSha256(join(old, name)));
  const app = createGateway({
    registry: { products: [{ name: "motion", serviceUrl: "http://motion.example" }] },
    shellDir: output,
  });
  for (const [root, name] of [
    [shell, asset],
    [old, "assets/old-12345678.js"],
  ] as const) {
    const response = await app.request("/" + name);
    expect(response.status).toBe(200);
    expect(sha256(await response.text())).toBe(fileSha256(join(root, name)));
  }
  expect(existsSync(join(output, "release-manifest.json"))).toBe(false);
  expect(run().stderr).toContain("Use a new rollback shell directory");
});
