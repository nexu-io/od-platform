# Release artifact provenance

Release admission compares SHA-256 digests with build job outputs or GitHub
Actions records for `nexu-io/od-platform` (repository ID `1482228800`).
This is weaker than signed provenance. It relies on GitHub's live API, trusted
workflow code, job isolation and registry integrity. There is no independently
verifiable builder signature, SLSA predicate or proof of runner identity.
Missing, expired or conflicting evidence and API errors block admission.

## Gateway images

- Same-run publishers compare the pushed digest with the manifest at the build
  tag. Registration checks the producer output against the workflow, main
  commit, event, run and digest. Studio retains the original attempt on retry.
  Site merge also checks the regenerated Test receipt against the publish job
  output. Design compares the push result with the ECR tag digest.
- Production host registration verifies the original successful main dispatch,
  reusable workflow revision, jobs and attempt. It hashes the Actions receipt ZIP
  and compares the receipt with the tag, digest and files from the pulled host.
- The fixed Test bootstrap predates receipt uploads. Only the pinned
  [original run](https://github.com/nexu-io/od-platform/actions/runs/48018245129)
  and commit are eligible. Its run tag and fresh archive must both match the
  digest pinned in the workflow.
- Existing Orbit registrations keep their original digest, source and build URL.
  Deployment and runtime reads do not depend on Actions artifact retention.

## App descriptors

Use an authenticated GitHub CLI with Actions read access, Bash and jq. Keep
the platform commit, run ID and attempt from each approved build. Set
`OD_RELEASE_BUILDS` before installing, archiving or changing pointers with
the independent release CLI. The value has no default and contains no secrets.
For a single build use the first form. For targets from different builds use
the second form, keyed by the full `version` of each graph.

```sh
export OD_RELEASE_BUILDS="$PLATFORM_SHA:$RUN_ID.$ATTEMPT"
export OD_RELEASE_BUILDS="$STABLE=$SHA_A:$RUN_A.$ATTEMPT_A,$FALLBACK=$SHA_B:$RUN_B.$ATTEMPT_B"
```

The CLI verifies each target's files and checks the exact bytes of `release.json`
against the Actions digest of the uncompressed artifact
`release-<run>-<attempt>-<descriptor-sha256>.json`. It requires a successful
main build at the specified platform SHA. The descriptor binds the product
source, which may differ from that SHA. The original packaged artifacts and
archive paths are unchanged.

| Graph                                       | Required workflow             | Event     |
| ------------------------------------------- | ----------------------------- | --------- |
| Independent Motion                          | `ci.yml`                      | main push |
| Registered Test App including remote Motion | `build-test-app.yml`          | manual    |
| Pinned Test Game fixtures                   | `build-game-test.yml`         | manual    |
| Staging Motion and Game                     | `publish-staging-release.yml` | manual    |
| Design Test candidate and fallback          | `publish-design-test.yml`     | manual    |

Use a fresh reviewed build if a descriptor record is unavailable, including
for older graphs that predate these uploads. Plan for artifact retention when
selecting rollback targets. B4 is a packaged fallback. The local CI smoke uses
a test fixture. The main-only verification job independently checks the
downloaded Motion descriptor against the build output.

The read-only Design build record binds the run, attempt, commits, image
archive and both descriptors. Verification and protected publication each
check its digest before using the files. Rerun all jobs for a new attempt.

## Preview

The preview workflow hashes the downloaded ZIP against the upload output.
The publisher verifies the successful main dispatch, artifact identity,
archive digest and embedded PR and build metadata before signing the
existing Test envelope. The separate Ed25519 signature and Access, PR and
baseline checks remain necessary.

## CI credentials

AWS role assumption uses GitHub OIDC; npm publication uses trusted publishing;
GHCR and the Actions API use job-scoped GitHub credentials. The remaining
static secrets are Orbit release-registration tokens and the Sentry CI upload
token. Restrict each Orbit token to its dedicated application and release
registration/publication scope, avoid personal/admin tokens, and target a
seven-day rotation until Orbit supports workload token exchange. Keep the
Sentry token dedicated to CI upload (`org:ci`) and rotate it at most every
30 days. Actual issuance and expiry policies are managed outside this repo.

The repository's immutable OIDC subject includes its owner and repository IDs.
Keep the existing AWS trust conditions for the exact repository, ref or
environment and workflow. Immutable GitHub releases are an independent
repository setting.
