import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex } from "./contract-index.ts";

type Entry = {
  subpath: string;
  stem: string;
  sources: string;
  bootstrap?: true;
};
type Schema = { path: string; bootstrap?: true };
type PackageConfig = {
  directory: string;
  entries: readonly Entry[];
  schemas: readonly Schema[];
};

const packages: readonly PackageConfig[] = [
  {
    directory: "contracts",
    entries: [
      { subpath: ".", stem: "index", sources: "src" },
      { subpath: "./testing", stem: "testing", sources: "src/testing" },
    ],
    schemas: [{ path: "schema/product-manifest.v1.json" }],
  },
  {
    directory: "shell-sdk",
    entries: [
      { subpath: ".", stem: "index", sources: "src" },
      { subpath: "./react", stem: "react", sources: "src/react" },
    ],
    schemas: [],
  },
];

export function sharedApiConfig(root: string, config = packages) {
  for (const pkg of config) {
    const path = join(root, "packages", pkg.directory, "package.json");
    const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(manifest) || manifest.name !== `@opendesignai/${pkg.directory}`)
      throw new Error(`Invalid shared API manifest ${path}`);
    const exports = Object.fromEntries([
      ...pkg.entries.map(({ subpath, stem }) => [
        subpath,
        { types: `./dist/${stem}.d.ts`, default: `./dist/${stem}.js` },
      ]),
      ...pkg.schemas.map(({ path: schema }) => [`./${schema}`, `./${schema}`]),
      ["./package.json", "./package.json"],
    ]);
    if (Object.keys(exports).length !== pkg.entries.length + pkg.schemas.length + 1)
      throw new Error(`Duplicate shared API export configuration ${path}`);
    assertIndex(exports, manifest.exports, `${path} shared API exports`);
  }
  return config;
}
