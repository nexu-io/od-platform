# Fixed Test Design machine acceptance

This is an operator-approved, single-run synthetic rehearsal for the fixed Test
origin `https://apps-test.powerformer.net`, not a new product session or a
production authentication mechanism. The shared human and PR preview Access
verifier stays unchanged. The independent machine verifier is absent unless the
fixed Test Design gateway explicitly mounts its dedicated allowlist. Its signed
application JWT must match the existing issuer/AUD, service identity claim,
RS256 signature and validity window. A short-lived projected allowlist holds
only the SHA-256 of the exact Client ID and its UTC deadline, mounted read-only at
`/run/od-design-test-machine/allowlist.json` and selected by
`OD_DESIGN_TEST_MACHINE_ALLOWLIST_PATH`. Missing, malformed,
expired or unmatched allowlists cannot grant Design machine admission. Do not
run two acceptances concurrently.

The machine guard scopes the configured identity at the gateway to Design
shell/immutable assets, the synthetic workspace APIs, shared read-only shell
assets, the Game Test fixture and Motion shell entry. It does not grant Motion
or Game product authentication. The full-host Access application also covers
existing direct ALB routes that do not reach the gateway; those continue to
require their original product authorization. Do not describe the Access
application itself as a path-level ACL. Unknown pre-existing machine identities
receive no new Design admission or altered non-Design behavior. On a known machine
denial the structured gateway audit includes a fixed reason enum (for example,
`jwt_issued_at_future` or `jwks_unavailable`), never a claim, key, token, hash,
request path or raw exception. The public response remains the same generic 403.
The machine verifier accepts exactly the configured application AUD as one
case-sensitive string or a singleton array containing that string ([RFC 7519,
section 4.1.3](https://www.rfc-editor.org/rfc/rfc7519#section-4.1.3)). Extra
audiences (including duplicates), empty values, wrong values and malformed
shapes are rejected. The audience denial reasons distinguish scalar mismatch,
array mismatch, multiple values and invalid shape without logging the claim.
The issuer, signature, identity, time and route checks are unchanged.

## Authorized operator lifecycle

Follow the fixed Test release and hold gates first. Verify the running gateway
image, both graph bindings and Design registry; do not create a token for a
host that has not been reviewed. Use the existing exact-host Access application
only (verify its single destination, issuer/AUD and existing policies before
any mutation). The operator, not the runner, owns Cloudflare changes and the
one dedicated Test allowlist projection. No shared/reusable policy, DNS, WAF,
organization setting, human SSO policy or historical token changes.

1. With approved account-scoped Access Service Tokens Write permission, issue
   a uniquely named **one-hour** service token just before the run. Use the
   [Cloudflare service-token API](https://developers.cloudflare.com/api/zero-trust/access/service-tokens/methods/create/):
   `POST /client/v4/accounts/{account_id}/access/service_tokens` with JSON
   `{"name":"od-design-fixed-test-acceptance-<run-id>","duration":"1h"}`.
   Never print or persist the create-response Client ID/Secret. Keep the pair
   in a protected process/pipe; record only the resource ID and expiry for
   cleanup. The exact Client ID's SHA-256 (not the original Client ID) is the
   allowlist identity; hash the exact UTF-8 bytes without an added newline.
2. The authorized Test operator creates the dedicated optional Secret
   `openmotion/od-platform-design-test-machine-allowlist` with exactly one key
   `allowlist.json`, containing
   `{"schema":1,"clientIdSha256":"<64 lowercase hex>","expiresAt":"<UTC Z timestamp>"}`.
   The deadline must not exceed the newly issued token expiry, one hour or
   the approved Test hold deadline. Never put the pair in this Secret. Verify
   the projection on both current gateway replicas before attaching a policy.
3. With Access Apps and Policies Write permission, append a single app-local
   Service Auth (`non_identity`) policy for that exact token resource ID,
   with unique precedence and one-hour session duration. The
   [app-local policy API](https://developers.cloudflare.com/api/zero-trust/access/applications/policies/methods/create/)
   is documented as deprecated; use only the supported operator path that
   preserves all existing policies and the app config. If the app-local
   endpoint is unavailable, stop rather than create a shared policy or replace
   existing policies. `POST /client/v4/accounts/{account_id}/access/apps/{app_id}/policies`
   body: `{"name":"od-design-fixed-test-acceptance-<run-id>","decision":"non_identity","include":[{"service_token":{"token_id":"<new resource id>"}}],"require":[],"exclude":[],"precedence":<next unique integer>,"session_duration":"1h"}`.
   Read back only policy ID, exact token resource ID, decision and unchanged
   application/destination/policies. Do not use a wildcard or Any Valid Service
   Token selector.
4. From a trusted platform checkout with installed E2E dependencies and
   Chromium, invoke the reusable headless entry:

   ```sh
   # Owner's protected process writes {"clientId":"…","clientSecret":"…"} as a single JSON object to stdin.
   # The credential-producing stage must not print or save the pair.
   OD_EXPECTED_DESIGN_RELEASE=<64-hex-release> \
   OD_ACCEPTANCE_OUTPUT=<absolute-private-report-directory> \
   node e2e/fixed-design-machine-acceptance.ts
   ```

   This command expects a protected stdin pipe, not a TTY or credential command
   line arguments. Disable debug logging, tracing and shell xtrace. It creates a
   fresh headless context with service workers and WebSockets blocked, a separate
   memory-only HTTP transport and no Set-Cookie forwarded to the page. It attaches the pair only
   to strictly allowlisted requests on the exact HTTPS origin, does not follow
   redirects with credentials, and never exports browser storage or cookies.
   It creates and deletes one synthetic project, verifies the immutable graph,
   upload, deep link/reload/CSS, then Game fixture and Motion shell entry. It
   requires the fixed Test packaged Motion host (not remote Motion import maps)
   and does not touch real files or call Motion/Game product data APIs. Failures
   print only the stage and, if cleanup failed, the synthetic project ID.

5. In operator cleanup (also on failure): remove only the new app-local policy
   (`DELETE /client/v4/accounts/{account_id}/access/apps/{app_id}/policies/{policy_id}`),
   revoke only the new service token (`DELETE /client/v4/accounts/{account_id}/access/service_tokens/{service_token_id}`),
   delete the dedicated hashed allowlist Secret, and discard the process pair.
   Verify newly created policy/token no longer exist, original app/policies are
   unchanged and unauthenticated fixed Test access remains denied. Never revoke
   all app sessions or an existing historical token. A run is not complete
   until cleanup succeeds; report any partial failure to the operator. Restore
   the temporary Design opt-in and Test gateway hold using the applicable
   reviewed rollback plan. Disable the machine projection flag along with
   Design before deploying the bundled gateway; a machine verifier cannot
   start without Design. Old unconfigured machine identities remain unchanged;
   do not leave an issued identity active after removing its allowlist.

References: [Cloudflare service credentials](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/),
[application JWT service claims](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/#service-token-authentication).

### Failure evidence

The headless runner identifies the fixed stage and assertion on failure and
records a bounded list of HTTP statuses and scoped URL paths. Query strings,
external URLs, unknown path values, project identifiers and preview scopes are
not recorded. It reports only the expected/absent/different release marker,
expected import-map and registry/frame presence, page error count, and fixed
console-error categories; it never prints a raw browser or transport error.
The expected Design entry is checked against the bound document before waiting
for the workbench. Where the same-origin shell document can be verified,
`fixed-test-machine-failure.png` is saved in the private output directory
with common identity/input surfaces masked for operator review. Unknown
documents (including Access pages) are not captured. Failure evidence does not
change request scope, credential transport, or cleanup requirements.
