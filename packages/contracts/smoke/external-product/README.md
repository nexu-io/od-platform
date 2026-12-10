# External product fixture

A minimal product used by `scripts/check-contract-pack.ts`. The script copies this
directory to a temporary folder outside the workspace, installs `@opendesignai/contracts` and
`@opendesignai/shell-sdk` from the packed tarballs (plus react, react-dom, vitest, happy-dom,
TypeScript and `@types/react` from the registry), and runs `test/*.test.js`. It proves the
contract tests, the shell SDK and its React entry (`@opendesignai/shell-sdk/react`, with React as
the product's own peer) work in a repository that has no od-platform source. Then it runs
`tsc --noEmit` on `types/` (including the Game example also exercised at runtime;
`tsconfig.json`: strict, no `skipLibCheck`), with bundler
resolution and with `nodenext`, so the published declarations of every entry must type-check
in a product.

It is not part of the workspace: nothing here is built or run by the root `pnpm test` or
`pnpm typecheck`.
