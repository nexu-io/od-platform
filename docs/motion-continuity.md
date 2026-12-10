# Motion returning-user continuity gate

This opt-in gate is for platform **migration** only, not the standalone Game
release. Use fixed Test or approved private staging. Do not deploy, edit
routing, follow redirects, use user credentials, or send writes with the script.

The [sample matrix](../scripts/fixtures/motion-continuity.json) contains
synthetic historical IDs and documented old URLs, never customer records.
Each row is `[id, method, path, check]`; `receipt` rows are not sent. URLs with
hashes require a separate client-navigation check because HTTP omits fragments.
The unclaimed adjacent `/games` path must retain its shell HTML 404, not become a Game page.

## Q handoff

For each independently observed entrance state, run from the repository root
(repeat with `precise` and `restored`, using the same prior-release asset):

```sh
node scripts/check-motion-continuity.ts capture https://apps-test.powerformer.net \
  baseline "$OLD_CHUNK_PATH" "$OLD_CHUNK_SHA256" > baseline.json
```

Use a deferred JS/CSS key and byte SHA-256 from the approved previous release,
not the current HTML. For an existing, approved non-production **machine**
Access identity only, the operator may inject
`OD_MOTION_CONTINUITY_ACCESS_CLIENT_ID` and
`OD_MOTION_CONTINUITY_ACCESS_CLIENT_SECRET` using its secret manager, never
command arguments or receipts. Both default to unset; no user cookie or
browser authentication state is accepted, and no credentials are provisioned.
An Access login, timeout, unexpected response or missing
asset is not a pass. Capture reads only anonymous headers and public static
asset/OAuth metadata bytes; does not follow redirects or read project bodies.
It writes sample IDs, status, media category, static SHA-256, phase and time
window. No credentials, raw redirect URLs, identity or IP are saved.

Have the entrance operator independently read the active route table before
and after each capture and correlate actual backend reception using the
`X-OD-Motion-Continuity: <run>:<id>` probe marker (or a separately verified
equivalent observation). Export only sanitized evidence. Capture does not
verify that a phase label corresponds to actual deployed routing.

Supply a separate `proof.json` with:

- `states`: precisely one `{run, routeDigest, gameTarget}` per capture. `run`
  is the capture's UUID, `routeDigest` is SHA-256 of the normalized effective
  ingress/hosted routing map from independent readback (including paths,
  priorities and targets, excluding transient fields), and `gameTarget` is
  the actual target service name for the signed Game page path. Baseline and
  restored must match; precise must differ.
- `rows`: exactly one `{id, run, owner, target, digest, passed}` per sample
  and capture. `owner` must be `motion`, `target` is the actual stable
  Motion-serving target name (optionally namespace/service), and `digest`
  is its observed image SHA-256 without the prefix. Names and digest must
  agree across phases. `passed` is true only if independent reception and
  the applicable assertion were verified; no inferred owner from HTTP 200,
  cache hit, fixture, manifest alone, or synthetic receipt.

The independent QA operator uses only isolated Test fixtures and provides
booleans, not identity, cookies, project IDs, raw logs or payment details:

- `qa-bookmarks`: load root query/hash, editor, /motion and design bookmarks
  in browser; canonical destinations and fragment/query survive.
- `qa-project` / `project-write`: reopen the same preexisting isolated
  project; an edit already in flight reaches the same Motion writer once.
- `qa-game-id` / `qa-share`: reopen a preexisting legacy Game ID in Motion
  and play its original shared URL; no reinterpretation as a new Game ID.
- `auth-callback` / `qa-billing`: existing login callback completes at
  Motion; sandbox checkout return and ledger settle exactly once in the
  original workspace, not just successful HTTP.
- `qa-held-tab`: retain original document and deferred chunk through both
  switches, navigate without a new document, then reload safely.
- `qa-mcp-stream` / `qa-editor-stream`: hold original MCP and editor SSE
  connections across both switches; continued traffic, no reconnect or
  repeated operation. No token/session data in the receipt.

```sh
node scripts/check-motion-continuity.ts sign baseline.json precise.json restored.json proof.json
```

The signer reports each sample and exits nonzero for any Hold. Preserve
independent supporting receipts separately. This is not a cryptographic
attestation; QA must verify the input provenance. No capture or fixture can
replace the actual three-state evidence. Missing or overlapping signed Game
paths are migration Hold, never a reason to expand prefixes or delay phase 2.
