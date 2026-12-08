# Source contract index (C-08)

`registry/contract-index.json` records the producer graph for publishable packages under
`packages/`, including their versions, public exports and resolved inter-package dependencies.
It fingerprints each producer's non-test source and build configuration, transitively imported or
re-exported repository files and inherited TypeScript configuration, committed API snapshots
and published schema files by SHA-256. The index also fingerprints its own JSON schema in
`registry/contract-index.schema.json`.

After changing producer inputs, regenerate and commit the index with the change.

```sh
node scripts/contract-index.ts update
node scripts/contract-index.ts check
```

FF-33 runs the check in the harness and rejects missing, stale or changed keys, identifying the
producer and file. To regenerate from a tag or full commit SHA, read the Git tree directly:

```sh
node scripts/contract-index.ts generate <tag-or-commit>
node scripts/contract-index.ts check <tag-or-commit>
```

The generator uses repository-relative paths, sorted file names and raw file bytes. The source
index contains no timestamps or commit identifier, so it can be committed without a circular
hash dependency. A release index can bind these bytes, the full commit SHA and the packed
artifacts once they exist. The graph follows repository-relative module imports, including SDK
registry inputs, gateway code imported by dev-runtime and the shared shell offer/build helpers.
The generator validates against the JSON schema. The separately built Vite shell embedded in
dev-runtime and workspace toolchain inputs are identified by the commit and release artifacts.
