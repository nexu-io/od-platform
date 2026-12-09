import { join, resolve } from "node:path";
import { assertPackedBoundary } from "./lib/package-boundary.ts";
import { pack } from "./lib/packed-fixture.ts";
import { pnpm } from "./lib/pnpm.ts";
import { tempDirectory } from "./lib/temp-directory.ts";
import { sharedApiConfig, sharedPackFiles } from "./lib/shared-api-config.ts";

const root = resolve(import.meta.dirname, "..");
const packages = sharedApiConfig(root);
pnpm(
  [...packages.flatMap(({ directory }) => ["--filter", `@opendesignai/${directory}`]), "build"],
  root,
);

using work = tempDirectory("od-package-boundary-");
for (const pkg of packages) {
  const dir = pkg.directory;
  const tarball = pack(
    {
      name: `@opendesignai/${dir}`,
      dir: join(root, "packages", dir),
      files: sharedPackFiles(pkg),
    },
    work.path,
  );
  assertPackedBoundary(join(work.path, tarball));
}
console.log("FF-22: contracts and SDK tarballs do not refer to files outside their package.");
