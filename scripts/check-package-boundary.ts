import { join, resolve } from "node:path";
import { assertPackedBoundary } from "./lib/package-boundary.ts";
import { pack } from "./lib/packed-fixture.ts";
import { pnpm } from "./lib/pnpm.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const root = resolve(import.meta.dirname, "..");
const packages = ["contracts", "shell-sdk"];
pnpm([...packages.flatMap((name) => ["--filter", `@opendesignai/${name}`]), "build"], root);

using work = tempDirectory("od-package-boundary-");
for (const dir of packages) {
  const tarball = pack(
    {
      name: `@opendesignai/${dir}`,
      dir: join(root, "packages", dir),
      files: ["dist/index.js", "dist/index.d.ts"],
    },
    work.path,
  );
  assertPackedBoundary(join(work.path, tarball));
}
console.log("FF-22: contracts and SDK tarballs do not refer to files outside their package.");
