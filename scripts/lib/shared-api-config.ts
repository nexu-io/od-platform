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
  directory: "contracts" | "shell-sdk";
  entries: readonly Entry[];
  schemas: readonly Schema[];
};

const packages: readonly PackageConfig[] = [
  {
    directory: "contracts",
    entries: [
      { subpath: ".", stem: "index", sources: "src" },
      { subpath: "./testing", stem: "testing", sources: "src/testing" },
      { subpath: "./rollout", stem: "rollout", sources: "src/rollout", bootstrap: true },
    ],
    schemas: [
      { path: "schema/product-manifest.v1.json" },
      { path: "schema/feature-tree.v1.json", bootstrap: true },
    ],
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
    for (const { subpath, stem, sources, bootstrap } of pkg.entries) {
      if (pkg.directory === "contracts" && stem === "capabilities")
        throw new Error("Reserved contracts capability snapshot stem");
      if (
        !/^[a-z][a-z0-9-]*$/.test(stem) ||
        (subpath === "." ? stem !== "index" || bootstrap : subpath !== `./${stem}`) ||
        !/^src(?:\/[A-Za-z0-9_-]+)*$/.test(sources)
      )
        throw new Error(`Invalid shared API entry configuration ${subpath}`);
    }
    if (new Set(pkg.entries.map(({ stem }) => stem)).size !== pkg.entries.length)
      throw new Error(`Duplicate shared API declaration stem ${path}`);
    for (const { path: schema } of pkg.schemas)
      if (!/^schema\/[a-z0-9][a-z0-9.-]*\.json$/.test(schema))
        throw new Error(`Invalid shared API schema path ${schema}`);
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

export function sharedPackFiles(pkg: PackageConfig): [string, ...string[]] {
  const files = [
    ...pkg.entries.flatMap(({ stem }) => [`dist/${stem}.js`, `dist/${stem}.d.ts`]),
    ...pkg.schemas.map(({ path }) => path),
    "package.json",
  ];
  if (!pkg.entries.length) throw new Error(`No typed entries configured for ${pkg.directory}`);
  return [files[0]!, ...files.slice(1)];
}

export function entrySnapshotName(pkg: PackageConfig, entry: Entry) {
  return `${pkg.directory}${entry.subpath === "." ? "" : `-${entry.stem}`}.api.d.ts`;
}

export function sharedSnapshotFiles(pkg: PackageConfig) {
  return [
    ...pkg.entries.map((entry) => entrySnapshotName(pkg, entry)),
    ...(pkg.directory === "contracts" && pkg.entries.some((entry) => entry.subpath === ".")
      ? ["contracts-capabilities.api.d.ts"]
      : []),
  ].toSorted();
}

export function packedImports(shared: readonly PackageConfig[]) {
  const entries = shared.flatMap((pkg) => {
    const name = `@opendesignai/${pkg.directory}`;
    return [
      ...pkg.entries.map(({ subpath }) => ({
        specifier: subpath === "." ? name : `${name}/${subpath.slice(2)}`,
        schema: false,
      })),
      ...pkg.schemas.map(({ path }) => ({ specifier: `${name}/${path}`, schema: true })),
    ];
  });
  return (
    entries
      .map(({ specifier, schema }, index) => {
        const binding = `entry${index}`;
        return `import ${schema ? binding : `* as ${binding}`} from ${JSON.stringify(specifier)}${schema ? ' with { type: "json" }' : ""};\nvoid ${binding};`;
      })
      .join("\n") + "\n"
  );
}
