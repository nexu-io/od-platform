## Why

Describe the problem and why it matters.

## What changed

Summarize the changes and what reviewers should inspect.

## Validation

List the checks you ran and their results. Identify any checks you skipped.

## Change scope

Check all that apply. Follow the repository's [CODEOWNERS](https://github.com/nexu-io/od-platform/blob/main/.github/CODEOWNERS) rules for approval.

- [ ] Shell (`apps/shell/`), contracts (`packages/contracts/`), SDK (`packages/shell-sdk/`), design system (`apps/shell/src/styles/`), harness config (`.harness/`, `.oxlintrc.json`), or CI (`.github/workflows/`). Obtain platform code owner approval.
- [ ] Gateway (`apps/gateway/`) or a change that depends on server-side behavior. Include a test environment validation record with the scenarios tested and their results.
- [ ] Public API in `packages/contracts/`. Explain compatibility with existing consumers and any versioning impact. See the [contract versioning rules](https://github.com/nexu-io/od-platform/blob/main/docs/contract.md#6-versioning).

## Review follow-up

The author owns follow-up. Verify feedback, validate fixes before pushing, reply with evidence, and re-request review after changes.

- [ ] Resolve addressed threads and report any blockers.
- [ ] Review required CI results and check for merge conflicts on the latest commit. Report anything still pending.
