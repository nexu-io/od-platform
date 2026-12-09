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

## Package release index (T2-03)

The two npm release workflows build and check a clean, reviewed checkout of the release tag.
Before packing, they write `release-manifest.json` containing the source index digest, committed
API snapshot hashes (the same source hashes recorded by the gateway release inventory), all
built declaration and schema hashes, the expected packed package manifest, and the hashes of
all package files. The index step independently checks the manifest against the build and Git
producer graph, then checks the actual pnpm tarball contents. It records both the SHA-256 and
npm SHA-512 SRI of the entire tarball.

The build and pack evidence can be reproduced locally without publishing. From a clean checkout
of the tag or full commit SHA, with the pinned Node, pnpm and frozen lockfile:

```sh
pnpm install --frozen-lockfile
pnpm check
pack_dir=$(mktemp -d)
node scripts/contract-release.ts manifest HEAD "$pack_dir" @opendesignai/contracts @opendesignai/shell-sdk
pnpm --filter @opendesignai/contracts pack --out "$pack_dir/contracts.tgz"
pnpm --filter @opendesignai/shell-sdk pack --out "$pack_dir/shell-sdk.tgz"
node scripts/contract-release.ts index HEAD "$pack_dir" @opendesignai/contracts @opendesignai/shell-sdk
```

For a dev-runtime release, use only `@opendesignai/dev-runtime` in the two script invocations
and pack it as `dev-runtime.tgz`. The index is byte-reproducible for identical commit, build
outputs and tarballs. No clock, machine path or mutable npm registry baseline enters the index.
The existing gateway release manifest continues to record its image assets and published API
compatibility evidence. The npm release manifest records the independent package build inputs.

Before the npm approval job, the archive job attaches `contract-index.json` and
`release-manifest.json` to the GitHub Release for the exact tag. Existing identical assets are
reused and different bytes fail the job. These assets remain available beyond Actions artifact
retention. The npm job verifies the archived index/manifest hashes and both the SHA-256 and
SHA-512 of the downloaded tarballs before publishing. An archived index describes the verified
artifact and can exist while npm approval or publication is pending. A failed release query only
permits creation when the CLI explicitly reports that the release is absent. Existing draft releases
are rejected. GitHub creates a temporary draft when uploading assets to a new release, so an
interrupted creation can leave a draft; the release owner must inspect and resolve that specific
draft before rerunning the archive job.

### Consumer lookup

Obtain the full producer commit from npm provenance and `dist.integrity` from the package's
registry metadata or lockfile. Fetch tags and identify the tags pointing to the commit. A commit
can have both a shared package and a dev-runtime release tag.

```sh
git fetch --tags
git tag --points-at "$commit"
mkdir -p /tmp/od-contract-lookup
gh release download "$tag" --repo nexu-io/od-platform --pattern contract-index.json \
  --output "/tmp/od-contract-lookup/$tag.json"
node scripts/contract-release.ts lookup "$commit" "$integrity" /tmp/od-contract-lookup/*.json
```

Download the index for each relevant tag. Lookup fails unless exactly one index matches both
commit and integrity. The release index embeds the producer graph and the manifest digest;
its own SHA-256 is the digest interface for the future release snapshot (T2-01).
Historical releases before T2-03 do not have these assets.

### Test candidate receipt (internal v1)

`registry/contract-receipt.schema.json` defines the internal candidate evidence envelope.
Candidates are **not publishable**, including when their package versions equal published
versions. Install only the verified immutable artifact's tarball, with its exact SRI;
never use a semver range or dist-tag to name a candidate. The release index contains
the built API/schema hashes; the receipt binds that index and manifest by digest.

The artifact ID and SHA-256 identify the uploaded pack archive, not the receipt's own
artifact. Generate the receipt after checking that archive is retrievable and verified,
then retain the receipt separately. A trusted main workflow must establish the source
commit, successful required check run IDs, merged PR and its registered delivery pairs
from authoritative records. For this GitHub Actions v1 receipt, use run ID, attempt
and job ID in the source record ID. Record the authoritative PR merge as `mergeAt`,
and verified pack archive availability as `occurredAt`, in UTC. The ledger records
`ingestedAt` separately without altering an immutable CI artifact. Measure candidate
availability only after the separate receipt artifact is also retrievable and verified.

Schema conformance only checks shape. A verifier must also check the actual bytes, exact
run/job identity, registered delivery binding, event times and approved source. A PR,
comment, or locally generated fixture cannot approve a candidate or prove it was
published. Missing facts remain unknown, not successful measurement samples.

### Consumer receipt (internal v1)

The same schema accepts `kind: "consumer"` evidence for one resolved producer package and
one consumer artifact/distribution surface. If an artifact consumes several producer packages,
emit a receipt per package; append a stable subject suffix to the run/attempt/job source
record ID so one job can emit multiple receipts without conflicting deduplication keys. Distinguish workbench products, runtime npm SDKs and inline
runtime builds; a package-level test alone cannot establish the inline artifact's behavior.

Record the lockfile digest and actually resolved SRI, a digest of the installed package's
canonical sorted file/hash inventory, the consumer artifact digest and the host/service
digests tested. Bind each matrix case to its test report digest and verdict. Receipt
generation and verification must use the real installed files, lockfile, reports and
build artifact, not copy expected hashes from PR inputs.

Candidate and published producer references are mutually exclusive. Resolve the candidate
pack and separate receipt by immutable artifact IDs and digests; for published packages,
verify exact-version registry metadata/provenance and the approved release's archive.
No failed/indeterminate verdict or missing/unchecked producer identity can establish
Test acceptance. The schema is necessary shape validation, not approval or acceptance.
