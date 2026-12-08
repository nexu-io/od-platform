import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import contracts from "../packages/contracts/package.json" with { type: "json" };
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { MOTION_PACKAGE } from "../registry/motion-delivery.ts";
import { fileSha256, shellAssetHashes } from "./lib/gateway-inventory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";

const [shell, target, tarball, source] = process.argv.slice(2);
if (!shell || !target || (source && (!tarball || !/^[a-f0-9]{40}$/.test(source)))) {
  throw new Error(
    "Usage: build-gateway-inventory.ts <shell> <target> [motion-tarball] [source-sha]",
  );
}

assertPublicTree(shell);

const api = new URL("../packages/contracts/api/", import.meta.url);
const startup = join(shell, STARTUP_ASSET);
const product = tarball
  ? (JSON.parse(
      readFileSync(
        new URL(`../.compose/node_modules/${MOTION_PACKAGE}/package.json`, import.meta.url),
        "utf8",
      ),
    ) as { version: string })
  : undefined;
const inventory = {
  schema: 1,
  assets: shellAssetHashes(join(shell, "assets")),
  startup: {
    "index.html": fileSha256(join(shell, "index.html")),
    ...(existsSync(startup) && {
      [STARTUP_ASSET]: {
        sha256: fileSha256(startup),
        document: JSON.parse(readFileSync(startup, "utf8")) as unknown,
      },
    }),
  },
  products:
    tarball && product
      ? {
          [MOTION_PACKAGE]: {
            version: product.version,
            tarballSha256: fileSha256(tarball),
            ...(source && { source }),
          },
        }
      : {},
  contracts: {
    version: contracts.version,
    api: Object.fromEntries(
      readdirSync(api)
        .filter((file) => file.endsWith(".api.d.ts"))
        .toSorted()
        .map((file) => [file, fileSha256(new URL(file, api))]),
    ),
  },
};
if (!Object.keys(inventory.assets).length) throw new Error("No immutable shell assets");
writeFileSync(target, JSON.stringify(inventory) + "\n");
