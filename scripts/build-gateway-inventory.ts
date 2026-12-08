import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { MOTION_PACKAGE } from "../registry/motion-delivery.ts";
import { fileSha256, shellAssetHashes } from "./lib/gateway-inventory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";
import { sharedPackageInventory } from "./lib/shared-package-inventory.ts";

export async function buildGatewayInventory(
  root: string,
  shell: string,
  tarball?: string,
  source?: string,
) {
  assertPublicTree(shell);
  const startup = join(shell, STARTUP_ASSET);
  const product = tarball
    ? (JSON.parse(
        readFileSync(join(root, ".compose/node_modules", MOTION_PACKAGE, "package.json"), "utf8"),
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
    ...(await sharedPackageInventory(root)),
  };
  if (!Object.keys(inventory.assets).length) throw new Error("No immutable shell assets");
  return inventory;
}

if (import.meta.main) {
  const [shell, target, tarball, source] = process.argv.slice(2);
  if (!shell || !target || (source && (!tarball || !/^[a-f0-9]{40}$/.test(source)))) {
    throw new Error(
      "Usage: build-gateway-inventory.ts <shell> <target> [motion-tarball] [source-sha]",
    );
  }

  writeFileSync(
    target,
    JSON.stringify(
      await buildGatewayInventory(resolve(import.meta.dirname, ".."), shell, tarball, source),
    ) + "\n",
  );
}
