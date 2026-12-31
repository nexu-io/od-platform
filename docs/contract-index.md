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

Shared package publication checks the exact npm version and tarball SRI before
archiving and again after npm environment approval. An already published version
requires prior immutable tag archive evidence; the archive job must match its
bytes. An exact verified retry skips npm publish rather than republishing, and
a missing/unverifiable registry record or previously unpublished version fails
closed. The preflight script travels with the verified archive and its SHA-256
is checked by the approved publish job.

### Consumer lookup

Obtain the exact version from the package's registry metadata or lockfile and set
`integrity` to the tarball's SHA-512 integrity value (`dist.integrity` on npm).
Set `tag` to `v<version>` for contracts and shell-sdk or `dev-runtime-v<version>` for dev-runtime.
In the platform checkout, resolve the release tag to the full producer commit.

```sh
git fetch --tags
commit=$(git rev-parse --verify "refs/tags/$tag^{commit}")
mkdir -p /tmp/od-contract-lookup
gh release download "$tag" --repo nexu-io/od-platform --pattern contract-index.json \
  --output "/tmp/od-contract-lookup/$tag.json"
node scripts/contract-release.ts lookup "$commit" "$integrity" /tmp/od-contract-lookup/*.json
```

Lookup fails unless exactly one index matches both commit and integrity. The release index
embeds the producer graph and the manifest digest. Its own SHA-256 is the digest interface
for the future release snapshot (T2-01).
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

After generating the release manifest, tarballs and index, the internal
`contract-release.ts candidate <commit> <pack-dir> <metadata.json>` command
revalidates package contents against the current build and commit and emits a
canonical candidate receipt: recursively sorted object keys, delivery ID order
and numeric check-run ID order. Supply a full commit SHA and event metadata as two-space
JSON with a final newline, timestamps at second or millisecond precision. The command
accepts only event metadata, never pack-derived identity. Its local output is not a trusted receipt; only the
authorized workflow may supply real API-verified event and archive metadata.

The internal source metadata command verifies the CI event's exact run and attempt,
and the uniquely associated merged main PR, against API records. Collect run.json
from the run-attempt endpoint, jobs.json from its jobs endpoint (complete page),
checks.json as an array of individually retrieved check-runs/{job-id}, rules.json
from rules/branches/main and pulls.json from commits/{commit}/pulls (both complete).
This verifies the active check policy at collection, not historical merge approvals.

For an eligible shared producer change, commit `registry/contract-delivery.json`
with `previousSourceIndexSha256`, `sourceIndexSha256` and `deliveries` pairs in that
reviewed PR. The digest pair binds the mapping to the exact graph change without a
circular commit hash, including when a previous graph is restored.
The source command verifies both Git source indexes (commit and first parent)
and refuses inherited mappings for unrelated commits. Use reviewed squash or merge
commits for this pilot; a multi-commit rebase with only earlier changes is not qualified.
Feature deliveries require a node with a card reference in the validated tree.
Shared package deliveries use `shared.contracts` or `shared.shell-sdk` as the receipt
node ID. The corresponding producer must have changed between the two indexes.
A collision with a live feature node fails validation. A delivery ID binds only one node.
The [rollout library](rollout.md) uses `shared.contracts` independently of feature flags.
Missing bindings block candidate evidence rather than inventing IDs from mutable PR text.

The Contract candidate workflow runs only after successful main push CI and a shared
producer graph change. Pack and receipt archives have separate run/attempt-specific
names and immutable IDs; each is retrieved and checked against the provider SHA-256.
It has read-only repository permissions and no npm environment. Reruns retain old
archives subject to repository artifact retention; record the verified receipt ID/digest
and completion time from the job summary. Never install based on the artifact name alone.

### Consumer receipt (internal v1)

The same schema accepts `kind: "consumer"` evidence per producer package, consumer artifact
and distribution surface (workbench product, runtime npm SDK or inline runtime build).
Use a source record ID of `runId:attempt:jobId:unscopedPackage:distributionSurface:consumerArtifactSha256`.
One job combines its tests for the same subject into one receipt. `pr` is optional if no
single PR owns the build; an unmerged PR receipt is not Test acceptance.

Hash the actual lockfile bytes, record the resolved SRI and require it to equal the package
SRI. Hash the installed inventory as a UTF-8 JSON array of [POSIX relative path, SHA-256]
pairs, sorted by path (lexicographic code units), two-space indentation and final newline.
Include all regular tarball files including package.json, using actual installed bytes,
not dependency directories or package manager metadata. Hash the final consumer product/SDK
tarball or the actual inline JS bytes in the published artifact, not source inputs.

Record each tested host ID, exact version/commit and deployed graph or runtime artifact
SHA-256. Service digests are exact OCI manifest SHA-256 hex by service ID; an empty map
means no services under test. Test report SHA-256 identifies retained report bytes.
`occurredAt` is the trusted CI verdict time; ingestion is separate. A passing gate requires
all matrix cases to pass, and the verifier must check the approved matrix is complete.

Producer refs are mutually exclusive and scoped to nexu-io/od-platform. For candidates,
verify distinct immutable pack and receipt artifact IDs/digests and the receipt bytes.
For published packages, check the approved release archive against the exact version's npm
metadata and tarball integrity. Use registry time[version] for `npmPublishedAt`.
A failed/indeterminate verdict or missing/unchecked producer identity cannot establish
Test acceptance. Shape validation is not approval or trusted evidence verification.

#### Verify consumer evidence (Test pilot)

Use separate, independently obtained inputs. A consumer must not choose its own approved
producer, source job, required matrix, or test verdict. These commands compare evidence;
they do not grant publication or rollout approval or authenticate arbitrary local files.
Supply explicit receipt, index, candidate, approval and measurement JSON files as
canonical JSON bytes (two-space indentation and a trailing newline); the candidate
receipt additionally uses its prescribed canonical key and array order. In the
producer and build commands, `candidate.json` is required in candidate mode and
forbidden in published mode.

- `node scripts/check-consumer-receipt.ts consumer.json approved-producer.json release-index.json [candidate.json]`
  compares canonical receipt/index bytes against the approved producer tuple
  `{packageName, package, producer}`. Approval comes from the verified candidate
  pack/receipt archive IDs and SHA-256 or the reviewed release archive and exact npm
  metadata.
- `node scripts/check-installed-contract.ts @opendesignai/contracts approved-package.json contracts.tgz installed-package-root`
  verifies exact installed package bytes against an independently approved tarball;
  `approved-package.json` is `{version, integrity, tarballSha256}`. This lower-level
  measurement alone does not prove dependency resolution.
- `node scripts/check-npm-consumption.ts consumer-root @opendesignai/contracts approved-package.json candidate contracts.tgz`
  measures an actual installed package and npm v2/v3 lockfile using the same
  `approved-package.json` identity. Pass the exact approved local tarball; use mode `published` only for an exact version and npm registry URL.
  Workspace links, semver candidate resolution, wrong installed bytes and missing
  package files fail. The root dependency category and exact spec must match; optional
  contract dependencies, overrides, aliases, bundles, extraneous/link/optional/devOptional/peer
  lock markers, a dev-only marker for a runtime dependency, self-reference and
  npm-shrinkwrap precedence are excluded. This initial adapter
  supports direct npm v2/v3 packages entries only, no pnpm/yarn, workspace,
  transitive or compiler/bundler alias resolution. The published path requires the
  canonical public npm registry tarball URL and approved local tarball bytes;
  it does not fetch, authorize or publish a package.
- `node scripts/check-consumer-build.ts consumer.json approved-build.json release-index.json measurements.json [candidate.json]`
  combines the above with consumer artifact and test report byte verification and
  complete host/service matrix coverage. `approved-build.json` contains `producer`
  (the approved tuple), `source` (sourceRef, commit, optional pr, hostKind, environment (test),
  distributionSurface, deliveries, `conclusion: "success"`, startedAt and completedAt)
  and `compatibility` (required exact hostId/hostVersion/hostSha256/serviceDigests rows).
  `measurements.json` contains `environment` (test), `root`, `tarball`, `consumerArtifact`, `testReport`
  and executed `compatibility` rows with hostId, hostVersion, hostArtifact path,
  `services` (service ID to OCI manifest file paths), testReport path and `verdict: "pass"`. The consumer
  runner must retain these bytes and supply the measured paths and verdict from
  its actual test execution. A controller must verify the source repo, run, job,
  commit, environment and artifact provenance independently before accepting
  the approval input; no local JSON file or successful comparator is sufficient
  proof of authority.

An application-specific trusted build/approval adapter and actual N/N-1 Test matrix
remain required. Inline IIFE and npm SDK are distinct runtime receipt surfaces.
Fixture receipts and local comparator success are not real Test acceptance.
