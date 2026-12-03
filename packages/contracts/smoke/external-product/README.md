# External product fixture

A minimal product used by `scripts/check-contract-pack.mjs`. The script copies this
directory to a temporary folder outside the workspace, installs `@open-design/contracts`
from the packed tarball (plus vitest and happy-dom from the registry), and runs
`test/contract.test.js`. It proves the contract tests work in a repository that has no
od-platform source.

It is not part of the workspace: nothing here is built, linted for types, or run by the
root `pnpm test`.
