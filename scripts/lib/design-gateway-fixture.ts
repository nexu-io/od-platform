import design from "./design-gateway.json" with { type: "json" };
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { shellAssetHashes } from "./gateway-inventory.ts";
import pin from "../../compose/motion-pin.json" with { type: "json" };
import { MOTION_PACKAGE, SHARED_BUILD_FILE } from "../../registry/motion-delivery.ts";

export function designReceiptFixture(shell: string, output: string, image: string) {
  const assets = shellAssetHashes(join(shell, "assets"));
  const products = { [MOTION_PACKAGE]: { source: pin.commit } };
  writeFileSync(
    join(shell, "release-manifest.json"),
    JSON.stringify({ schema: 1, assets, products }),
  );
  execFileSync(process.execPath, ["scripts/check-design-shell.ts", shell]);
  const archive = join(output, "shell.tar");
  execFileSync("tar", [
    "-C",
    shell,
    "-cf",
    archive,
    "assets",
    "release-manifest.json",
    SHARED_BUILD_FILE,
  ]);
  execFileSync(
    "bash",
    [
      "--norc",
      "-euc",
      'source scripts/lib/design-gateway.sh; design_receipts "$1" 42.1 "$2" "$3"',
      "fixture",
      image,
      archive,
      output,
    ],
    {
      env: {
        PATH: "/usr/bin:/bin",
        GITHUB_REF: "refs/heads/feat/design-gateway",
        GITHUB_SHA: "a".repeat(40),
        SOURCE: design.source,
        REVIEW_ID: "7000000123",
      },
    },
  );
  return join(output, "image.txt");
}
