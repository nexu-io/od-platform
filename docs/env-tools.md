# Read-only environment and promotion tools

The platform owns the evidence joins for gateway image promotions. Orbit still owns
deployment, lanes, approvals, rollback and desired revisions. These commands never
create or approve a deployment, change a pointer, write to S3, or invoke Kubernetes
exec. Run them in a release/operations job with only Orbit read access, Kubernetes
get/list access to the indicated workloads and Applications, S3 GetObject on
release inventories, HTTPS access to the environment, and read access to the
private evidence directory. They use the standard CLI credential providers and
do not read credential files themselves. Do not pass credentials in the catalog,
evidence, CLI arguments or logs.

```sh
pnpm --silent env:status --env test,staging,prod --app motion --json
pnpm --silent env:status --env gr-a --app motion --json --require-converged
pnpm --silent env:promote-check --from test --to staging --digest "$DIGEST" \
  --evidence "$EVIDENCE_DIR"
```

Both commands emit schema-1 JSON, even without `--json`. Use pnpm's `--silent`
to omit its own script preamble. Exit codes are stable:

| Code | Status                                                        | Promote check                          |
| ---- | ------------------------------------------------------------- | -------------------------------------- |
| 0    | Complete; matches only when `--require-converged` is set      | All required checks pass               |
| 1    | Known drift or rollout with `--require-converged`             | Known blocking condition               |
| 2    | Unconfigured, stale, incomplete evidence or invalid arguments | Cannot establish eligibility (blocked) |

Individual layers expose `matched`, `drift`, `rolling`, `stale`,
`unavailable`, or `unconfigured`, along with a reason. Incomplete evidence
takes precedence over a known mismatch in the overall status; inspect the layers.
Cross-environment differences are informational: environments may deliberately
run different versions. Convergence refers to each environment's own desired state.

## Environment directory

`scripts/env/catalog.json` records the known fixed gateway Orbit app, the temporary
gr-a lane, and the product-to-backend mapping. A null entry is not configured;
an Orbit target with neither a desired release nor an observation is also not
configured. Staging is not an alias for prod: its own host, workload/Argo binding,
and archive must be supplied once the rehearsal topology is ready. A lane is
not a promotion source. No implicit fallback to the current kube context or
to another environment is allowed. Use `--catalog <file>` for a reviewed
environment directory with the same schema (for example, to name the job's
read-only kube context or to add a staging binding). A rehearsal entry may explicitly set `orbitTargetUrl` to the
registered prod Orbit target URL when its HTTPS probe uses a different host.
Promotion requires distinct probe origins, test → prod Orbit bindings and distinct
clusters/contexts for test → staging, and the same prod binding/cluster/context with an explicitly
separate rehearsal origin for staging → prod. The post-cutover independent
rehearsal workload needs its own approved desired-digest evidence source; until
that is wired, a rehearsal differing from Orbit’s formal prod digest cannot pass. Archive bucket/region are
non-secret configuration; the production archive is deliberately not populated
until its owner provisions it. The optional product `expectedDigest` is for
an independently reviewed lane backend image pin when no separate Orbit app exists.
Fixed targets must have Orbit approved generation and Argo observations.

On fixed Test the public HTTPS probe and the Orbit service address are distinct.
Only the registered Test app in the openmotion namespace on refly-test-eks can
match the internal gateway URL. Probes still use the public HTTPS origin.
The catalog's optional `registryScopes` lists complete product sets visible to
the probe. Fixed Test requires Motion and Game, with Design visible only to
admitted clients. Every set must contain all configured backend apps.
Without explicit sets the backend app names define the expected registry.
A registry entry alone grants no backend coverage. The multi-product sets
block single-product promotion even when the requested backend is healthy.

During rollback, check the Orbit receipt for each distinct serving image
against the fixed Test source, run, artifact and digest before reading the
isolated archive. Never reuse the desired image's receipt for another Pod.

The readers join the Orbit desired generation's deployment/release, observed
digest and observation time; Argo sync, health and generation; Deployment
generation, pinned container digest and all its ReplicaSet-owned Pods (including
surge and terminating Pods); the entrypoint's successful HTTPS release header;
the public product scope (only counts and a match result are output),
and the S3 immutable image release inventory. A release listed in Orbit is not
proof that it was deployed. Release lookup follows pages until the exact desired
release ID is found, with repeated/missing pages treated as unknown. The observation and Argo reconciliation must be at
most 15 minutes old. The same applies to live job receipts. A Pod's imageID is
checked independently of spec.image. If it is a platform manifest digest rather
than the pinned index digest, the tool blocks until an authoritative mapping is
available; it never assumes these different hashes correspond. Archive reads
cover both the desired and any still-serving image versions. Inventories must
contain the configured packaged product digest and a valid published API report.
Presence of a valid
archive manifest is evidence of the completed write-once archive step, not a
new per-object or per-Pod restore exercise.

## Private job evidence

The optional `--evidence <directory>` points to an **authenticated, job-owned**
directory of fresh read-only producer receipts at
`<directory>/<environment>/<app>/{pointer,runtime,promotion}.json`.
Do not accept artifacts from arbitrary PRs or operators as approval evidence.
Producers must validate their upstream evidence and references (including the
approval's scope and expiry); this CLI reconciles their identities with fresh
live reads, not the approval system itself. The producer wiring for per-Pod
manifest/pointer checks and the full compatibility matrix is not yet deployed.
Missing or invalid receipts block; no synthetic B4/generation-zero pointer,
empty compatibility matrix, or last-known-good snapshot can pass.

- `pointer.json`: `{environment,app,observedAt,pointer}`, where `pointer` is
  the raw, scoped schema-2 record plus audit (or the supported schema-1 legacy
  record). The existing pointer decoder validates audit and generation. Read
  the live store with its read-only identity; generation zero is only valid
  when independently observed by the producer.
- `runtime.json`: `{environment,app,observedAt,pods:[...]}`. Every actual
  gateway Pod must have exactly one entry with its `uid`, running image
  digest `image`, the complete `manifest` read from that image (same schema
  as `/app/release-manifest.json`), validated `hostFingerprint` (64 hex),
  observed pointer `generation` and selected `active` graph (64 hex or
  `b4`). Observe the actual reader state, not just the desired control
  document. For packaged-only hosts use a producer-verified content
  fingerprint and record the packaged tarball identity. A receipt must be
  newer than the Pod's container start. The tool hashes inventories and
  checks each against the archive of that Pod’s observed image. Live host
  fingerprints may be a subset of the pointer’s approved N/N-1 host cohort;
  packaged-only Pods of the same image must agree on their fingerprint.
- `promotion.json` lives under the destination scope. Its envelope consists of
  `environment`, `app`, `observedAt`, `from`, and the requested full image
  `digest`. `source` and `target` must equal the identities emitted by an
  earlier promote-check (gateway/backend digest, manifest digest, Orbit and
  pointer generation, gateway/backend Deployment generation,
  active/stable/candidate/fallback graphs, kill state, host fingerprints). The tool refreshes these before evaluating the
  receipt. The other fields are:
  - `matrix`: one `{host,graph,backend,result,reference}` per combination
    of live/retained host fingerprints, stable/candidate/fallback graph
    hashes (B4 resolves to its bundled tarball hash, not the word "b4"),
    and destination backend digest; `result` is `pass` or `fail`.
  - `retained`: explicit list of `{gateway,host,graph,kind,manifest,reference}`
    for other retained host/graph pairs. The producer validates the host/graph
    relation and references its checked receipt; the CLI independently rereads
    each gateway archive in the target bucket, compares its manifest hash,
    verifies its packaged product/API evidence, and for `kind: "b4"` checks the
    graph equals the archive’s bundled tarball hash. For `kind: "independent"`
    the producer must validate the separate graph inventory. Every pointer-approved
    non-serving host must be represented by a retained row. The current target version is the minimum predecessor
    when the digest changes. If the target already runs the candidate,
    another retained image is required.
  - `gates`: objects `{result,reference}` for contract, boundaries, backend-api,
    runtime-wiring, assets, business-config, session, rollback, model-identity
    (G0 through G8). Feed enforced gate results only; shadow (optional
    `shadow`) and symbol receipt digest (optional `symbolReceipt`) are advisory;
    preserve `pass`, `warn` and `fail` grades from these producers (optional
    `symbols`).
  - `versionIndex` and `backendBaseline`: full SHA-256 identities of the
    verified contract version index and product API baseline for this
    exact promotion. Both must be supplied by the respective gate producers.
    The archived gateway inventories' embedded published API evidence
    is independently checked, including its report hash.
  - `kase`, `approval`, `restore`: verified reference IDs for the scoped
    change, approval, and restore evidence. References are limited to KASE
    numbers and opaque Orbit deployment, approval or run IDs. No arbitrary
    notes, URLs or actor data are emitted.

The source must be converged on the requested digest, Orbit test-verified, and
the destination converged on its current state. The candidate archive must
exist at the destination and match the source's inventory. Every required
matrix cell, retained archive and enforced gate must pass. This version is
limited to a single configured app per gateway environment; it blocks
whole-image promotion when additional apps need checks. Only test → staging
and staging → prod are supported. A preflight pass does not confer release
authority or reserve the live state; re-read under the release job's normal
authorization and concurrency controls before any separately authorized action.
