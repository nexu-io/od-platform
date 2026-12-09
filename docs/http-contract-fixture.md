# HTTP compatibility fixture

The versioned `scripts/fixtures/http-contract/openapi.v1.json` is the wire baseline
for an isolated neutral HTTP fixture, not a product service or published contract.
The fixture test sends actual loopback HTTP requests to an independently implemented
endpoint and validates status, media type and body against the OpenAPI schemas.
It includes valid boundary values, invalid request fields/types/lengths, malformed JSON
and response shape drift controls.

Run `pnpm test scripts/lib/http-contract.test.ts`. A future separately approved
oasdiff shadow check compares exact Git base/head spec bytes and reports compatible,
incompatible or indeterminate. The fixture does not establish service behavior,
authorization, data ownership or production compatibility, and shadow reports do not
enforce a gate.
