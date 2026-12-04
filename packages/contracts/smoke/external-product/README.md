# External product fixture

A minimal product used by `scripts/check-contract-pack.mjs`. The script copies this
directory to a temporary folder outside the workspace, installs `@open-design/contracts` and
`@open-design/shell-sdk` from the packed tarballs (plus react, react-dom, vitest and happy-dom
from the registry), and runs `test/*.test.js`. It proves the contract tests, the shell SDK and
its React entry (`@open-design/shell-sdk/react`, with React as the product's own peer) work in
a repository that has no od-platform source.

It is not part of the workspace: nothing here is built, linted for types, or run by the
root `pnpm test`.
