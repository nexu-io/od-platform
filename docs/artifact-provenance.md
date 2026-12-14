# Release artifact provenance

Release admission uses GitHub Artifact Attestations (Sigstore and the in-toto
SLSA v1 build predicate). The producer signs the immutable subject, not an image
tag, build URL or human approval. Use a current GitHub CLI (2.102.0 or later)
with read access to the repository and, for OCI subjects, the registry.
Verification and publication fail closed on missing attestations, an unexpected
certificate, tampered bytes or unavailable verification services.

| Subject                                                             | Trusted signing workflow in `nexu-io/od-platform` on `refs/heads/main` |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Main gateway GHCR digest                                            | `gateway-release.yml` (reusable)                                       |
| Staging gateway digest, graph descriptors, receipt                  | `publish-staging-release.yml`                                          |
| Registered fixed Test App descriptor                                | [`build-test-app.yml`](test-app-release.md) on platform main           |
| Pinned Test Game fixture descriptors                                | `build-game-test.yml` on platform main                                 |
| Independent Motion graph descriptor                                 | `ci.yml` (main push only)                                              |
| Fixed Test Design image archive, build record and graph descriptors | `publish-design-test.yml`                                              |
| Fixed Test Design ECR digest                                        | `publish-design-test-artifacts.yml` (reusable)                         |
| Pilot PR preview ZIP                                                | `pr-preview-build.yml`                                                 |

All verifiers require the repository, the exact workflow certificate identity
(including main ref), the source ref, the SLSA provenance predicate and a
GitHub-hosted runner. When the platform build SHA is known, it is required too.
For App graphs built from another product repository, the verified descriptor
records the product source SHA; the signing certificate identifies the
platform build, not a signature from the product repository.

## Operators

- Gateway Orbit registration (including auto-publication to fixed Test) verifies
  the exact image digest and platform source SHA before calling Orbit. The legacy
  bootstrap path does not exempt the old RC from verification. Rebuild reviewed
  main rather than attempting to register a pre-attestation image. The signer
  identity covers all gateway build variants; the protected workflow's existing
  Motion and remote-host admission checks select the allowed variant for each target.
- The independent release descriptor `release.json` covers the release identity,
  mount manifest and every public file hash. Download the graph from the trusted
  CI run or immutable archive, preserve the descriptor bytes, and use the release
  CLI for installation and pointer changes. The CLI recomputes every file hash
  and verifies every immutable target (stable, candidate and emergency fallback)
  before moving the pointer. For staging use `--environment staging`; staging
  graphs and non-staging graphs have distinct metadata and signer policies.
  B4 is a packaged gateway fallback, not an independent graph.
- Local unsigned fixtures are only supported in test processes with the test
  verifier, not by an option to the release CLI. The CI smoke job exercises
  local file-store management using that fixture; a separate main-only job
  attests the independently built Motion descriptor using the real action.
- The Design build job has no OIDC or deployment credentials. A separate job
  attests the downloaded build outputs, and the protected publishing job
  verifies them before loading the image or requesting AWS credentials.
  Its signed build record binds all three file digests and the build attempt.
  Rerun all jobs, not only failed jobs, if a new attempt must publish.
- The preview publisher verifies the downloaded ZIP against the exact workflow
  and platform SHA before signing the existing Test preview envelope. The
  envelope's separate Ed25519 signature and Access/PR/baseline checks remain
  necessary. Keep that signing key with the trusted publisher; the gateway
  trusts its envelope, not arbitrary GitHub attestation metadata.

Previously archived unsigned graphs cannot be activated or ramped through the
release CLI. Rebuild and archive signed replacements for all immutable targets
before the first pointer change after adopting the policy. This includes any
retained rollback target. A Test Game graph without a reviewed signed producer
is not eligible for activation. The gateway continues serving already-selected
graphs; no runtime network dependency on Sigstore is introduced.

## CI credentials

AWS role assumption uses GitHub OIDC; npm publication uses trusted publishing;
GHCR and the attestation API use job-scoped GitHub credentials. The remaining
static secrets are Orbit release-registration tokens and the Sentry CI upload
token. Restrict each Orbit token to its dedicated application and release
registration/publication scope, avoid personal/admin tokens, and target a
seven-day rotation until Orbit supports workload token exchange. Keep the
Sentry token dedicated to CI upload (`org:ci`) and rotate it at most every
30 days. Actual issuance and expiry policies are managed outside this repo.

The repository's immutable OIDC subject includes its owner and repository IDs.
Keep the existing AWS trust conditions for the exact repository, ref or
environment and workflow; do not broaden them for the signing jobs. Immutable
GitHub releases are an additional repository setting, independent of the
attestation admission checks.
