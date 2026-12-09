# HTTP compatibility fixture

The versioned `scripts/fixtures/http-contract/openapi.v1.json` is the wire baseline
for an isolated neutral HTTP fixture, not a product service or published contract.
The fixture test sends actual loopback HTTP requests to an independently implemented
endpoint and validates status, media type and body against the OpenAPI schemas.
It includes both length boundaries, invalid request fields/types/lengths and roots,
malformed JSON, media types, unsupported methods/paths and response shape drift. The
fixture validates the referenced JSON Schemas (including local component references),
not the complete OpenAPI document meta-schema; the shadow tool must check that separately.

Run `pnpm test scripts/lib/http-contract.test.ts`. A future separately approved
oasdiff shadow check compares exact Git base/head spec bytes and reports compatible,
incompatible or indeterminate. The fixture does not establish service behavior,
authorization, data ownership or production compatibility, and shadow reports do not
enforce a gate.

The shadow tool is oasdiff 1.42.0, the same version as Motion's M10.
`scripts/install-oasdiff.sh` checks the archive against the SHA-256 recorded from
[the official v1.42.0 release checksums](https://github.com/oasdiff/oasdiff/releases/tag/v1.42.0).
It installs only to a caller-supplied isolated tool directory; no runtime dependency,
global install or production service is added.

The comparator uses the same absolute binary for version, validation and diff, in an
isolated directory with an empty inherited environment and explicit default policy.
It records exact supplied Git commits and spec SHA-256, binary/config SHA-256, verdict,
diagnostics and elapsed time. Missing/invalid evidence is indeterminate, never compatible.
