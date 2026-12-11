# Feature tree metadata

`registry/feature-tree.json` is the platform-owned registry. Version 1's sole
JSON Schema is exported as `@opendesignai/contracts/schema/feature-tree.v1.json`;
the registry remains separate and the TypeScript types remain internal. Product owners propose nodes for platform review.
The registry contains the platform-owned Test-only probe `motion.platform.flag-probe`
(OPEND-6790), under the isolated `motion-test-probe` root and
`motion-test-probe.platform` grouping parent. These are not real product or capability
registrations. Retire and remove all three together by 2027-01-31, preserving their
tombstones without reserving or retiring the real Motion product root. The future
Test gateway adapter must explicitly bind the probe to Motion’s actual registry upper
bound and use this isolated tree product ID for evaluation. Registration does not enable
any behavior; the four-level example lives only in tests.

- A globally unique, frozen `nodeId` identifies a product, capability, feature or subfeature.
  `productId` is the root's nodeId; `parentId` is null at that root, otherwise a registered
  node in the same product at the preceding level. Dotted IDs are opaque: renaming or moving
  within the level and product does not change the ID.
- `controlPlane` is workbench or runtime; group is only for grouping parents. The required
  `parentDeny: "deny-descendants"` declares that a denied parent denies every descendant,
  irrespective of child state. No evaluator or live flag value is defined in this metadata.
- `coarseFlagRef` names an existing product registry environment feature key (resolved
  against the target environment, not copied into this registry). `capabilityRef` is an
  exact name@major. Capability nodes reference only new capabilities and freeze their
  capability binding; pure grouping capability parents may omit the reference. The original
  nine host capabilities retain their contracts and behavior. References on feature nodes
  denote dependencies, not authority to redefine existing capabilities.
- `owner`, optional `team` and `cardRef` identify responsibility and the registration card.
  The card reference is `plane:<uuid>` or `linear:<uuid>` with a lowercase UUID; validation
  checks syntax, not tracker existence. Status development/rollout/full/retiring describes
  lifecycle, not authorization. Review or cleanup dates are real UTC calendar dates,
  inclusive through that day. New or changed overdue nodes fail validation. Unchanged
  overdue nodes warn, require owner review and must not receive new enablement/elevation.
  Calendar passage must not interrupt existing business. Retire permanently (no new
  enablement), drain callers, then remove with a permanent tombstone and Git audit history.

`pnpm verify` checks the instance and compares IDs against the trusted CI base. Overdue
unchanged nodes are prominently listed in the GitHub Actions step summary without failing
unrelated changes. Consume the schema from a verified contracts package or nonpublishable
Test pack at build time, not by copying registry source. The registry instance must be
distributed separately in a future trusted source/index/digest snapshot; it is not in
the package. Public runtime decision types and enablement remain separate work.

The schema package does not contain the registry instance, enable features or create
tracker cards. The contract candidate workflow intentionally fails closed for a qualifying
producer graph change without a registered node, frozen delivery ID and matching
reviewed contract-delivery mapping. The Test probe is not a product contract delivery;
no such reviewed mapping or real product node is registered yet.

## Delivery identity

Use nodeId as slice ID. Freeze a globally unique deliveryId per independent delivery on
its authoritative Plane/Linear card, reuse it across retries, and allocate a new one for
a later delivery. Each delivery has one authority card (UUID, display key for humans only);
the other tracker, if used, links to that card. PRs, artifact manifests and QA receipts
carry `deliveries: [{nodeId, deliveryId}]` and the delivery's cardRef. Link PR repo/number
and merge SHA to immutable artifact source/digest, then to QA execution/receipt and the
actual tested versions. Preserve historical tree paths. Aggregate leaf and parent deliveries
by unique deliveryId, actions by unique actionId/changeId and rollbacks by unique
rollbackAttemptId; recompute statistics from samples, do not add child durations or count
PRs as slices. This is a linkage convention, not an implemented receipt collector or real
QA evidence.

## Test workbench probe decision

The fixed Test gateway exposes `GET /__od/features/v1/motion.platform.flag-probe`.
This deprecated N-1 QA endpoint retains its local Motion account-ID semantics.
It returns a non-cacheable boolean decision and reason, with generation and digest
only for a verified identity and validated registered snapshot. The adapter checks the image's reviewed
metadata, actual Motion registry bound, trusted identity and workbench policy; it
rejects stale/conflicting generations and never falls back to an old allow
after a detected read failure. The gateway shares the App pointer lease
primitive, with a two-second background refresh and a hard five-second
lease from read start. The gateway validates the published tree during the image build,
then verifies registration digest, exact equality to that tree and policy at background refresh.
The OpenFeature server provider evaluates in memory per verified identity, and enforces the
policy's absolute expiration. Missing, cold, invalid or expired snapshots cannot allow;
requests never await feature snapshot storage. Without a trusted reader and identity resolver the probe stays off. No management
route or other-environment decision route is introduced. The evaluation/validation
modules are Node-only; the decision and observation types are exported by contracts.
Existing QA consumers may continue to use deprecated
`subscribeFeatureDecision(sdk, nodeId, listener, { capability, report })` from
`@opendesignai/shell-sdk`, rather than constructing gateway requests. It starts off, polls
while visible, clears stale decisions on an account change, and returns an unsubscribe.
The optional capability is a support check in addition to the gateway decision.
The report sink receives a sanitized event per read; it is not authorization, a persisted
analytics event, or an approved QA receipt.
The optional `OD_FEATURE_DDB_ENABLED=1` reader uses the dedicated Test IRSA role.
Only verified OIDC cookie sessions from Motion's `/auth/me` and account scopes are supported.

## Test OFREP workbench decisions

New clients use the OFREP v1 bulk endpoint `POST /ofrep/v1/evaluate/flags`, currently
mounted only in Test. Send `{"context":{"product":"motion"}}` as JSON. The product
namespace is a selector, not authorization. The gateway selects an explicit
browser-visible allowlist: currently only the Motion probe; other namespaces,
including `shell`, return an empty flag set. The server ignores browser identity,
consent and targeting attributes. Unknown, denied, anonymous and visitor subjects
receive stable/off decisions. For this account-only probe, evaluation uses the
canonical account ID from the #237 statistics consent authority after it verifies
the fixed-Test admission, session and current consent. The legacy QA endpoint
continues to evaluate its local-ID scopes; a new scope targeting canonical IDs
requires the normal reviewed writer flow. No visitor-to-account linking is performed.

The response is `{"flags":[{"key":"motion.platform.flag-probe","value":false,"reason":"DISABLED"}]}`,
or an OFREP flag error with `errorCode` if an admitted evaluation cannot be made.
No scope, account, digest, tree or internal policy is returned. The ETag hashes the
evaluated response (not the caller or the snapshot), and clients echo it verbatim in
`If-None-Match`. A match returns an empty 304, but consent is independently checked
on every evaluation, including conditional requests. Browser/proxy caching is
disabled. `od_feature_duration_seconds{phase="admission"}` includes the existing
#237 strong-consistency read; `phase="evaluation"` measures the separate in-memory
flag path. No positive consent cache is introduced.

`GET /__od/features/v1/events` is a same-origin SSE invalidation channel, not an
identity-bearing stream. It emits an initial `connected` event and a `refresh` event when the local
lease revision/status changes (checked every second), plus a heartbeat approximately
every three seconds. No personal data, flag value or key is in the event. Clients
must re-evaluate through OFREP; they also re-evaluate on heartbeats to check current
consent. The first connection frame is only a liveness signal; short client-side jitter
spreads the re-evaluation load. Each process permits 128 streams, time-limits them to 60 seconds and closes
on drain/disconnect. The release build validates the JSON Schema 2020-12 and tree
semantics; writer validation and CI comparison against the previous tree remain
required. A new generation is read in the background every two seconds; a cold
or expired lease fails closed rather than triggering a synchronous feature-store read.

### SDK opt-in migration (next additive shell-sdk release)

The shell may create `createShellFeatures()`; each product creates
`createProductFeatures(sdk)` from its own bridge once per mount. These are independent
mount-scoped domain wrappers with local providers, contexts, subscriptions and hooks.
The published @openfeature/web-sdk 1.10.0 does not yet expose the isolated API factory
([upstream issue](https://github.com/open-feature/js-sdk/issues/1373)); the wrapper does
not expose or modify the global/default provider or context. Disposing replaces the
domain provider with a no-op, clears its context/hooks/listeners and recycles the empty
slot. Replace the implementation with isolated API instances when the official factory
ships. This provides application-level isolation, not isolation from malicious
same-origin code using the global OpenFeature singleton directly.

```ts
const flags = await createProductFeatures(sdk, {
  context: { surface: "workbench" },
});
const render = () => {
  showProbe(flags.getBoolean("motion.platform.flag-probe"));
};
const unsubscribe = flags.subscribe(render);
render();
// At unmount:
unsubscribe();
await flags.dispose();
```

Use `setContext` to replace a mount's local scalar context; it does not supply
server targeting or authorization. Only the bridge-derived product namespace is
sent. All evaluations default off; data stays in memory. The SDK clears stale
values and cancels pending work on account/context/visibility change, falls back
to two-second conditional polling on SSE failure or heartbeat timeout, retries
SSE after five seconds and stops all work on disposal. A response has a maximum
five-second local freshness lease measured from request start. An optional
`report` sink runs via an OpenFeature hook on actual reads, unifying success and
error observations by product/key without including caller context or identity.
It is not a persisted tracking event, authorization or a QA receipt; only attach
an approved, consent-gated telemetry sink. No new tracking event is registered and
the default is no report. Older gateways returning 404 for OFREP stop transport work until context/session/visibility reset; the client stays off;
older SDKs can keep using the deprecated QA interface. No product repository or
published npm package changes as part of this migration.

## Game runtime 2.7a local adapter exercise

The packed consumer smoke (`pnpm contract:pack`) generates a separate synthetic
runtime snapshot and decisions with the existing Test evaluator, then installs
the local contract pack in a fresh external project. It validates each tree
against the packed schema, checks snapshot bytes against their local digest,
and exercises a
[read-only adapter](../packages/contracts/smoke/external-product/types/game-runtime-adapter.ts)
using the packed decision and observation types. The synthetic node is not a
registered Game node and the pack and snapshot are not approved Test artifacts.

The fixture's optional host reader returns an unknown response for one pinned
node; its example envelope extends the decision with `environment: "test"`,
`plane: "runtime"`, `nodeId` and `expiresAt` (UTC milliseconds). An allow requires a
positive generation, well-formed digest, exact node, future expiry and `STATIC`
reason. The trusted reader, not this client, verifies the snapshot digest. Older/conflicting generations, missing
fields, unavailable readers and expiry are off. The adapter reads on demand,
does not hold a cached allow, emits only the shared observation fields and
is disposed on host/subject/work-version change.

A real runtime adapter must get decisions from a trusted, separately approved
runtime service bound to its verified player and work version; this example
defines no HTTP endpoint, credentials, permission or service authorization.
UI observations are not QA receipts or access grants. Keep the existing host-first
global and inline fallback protocols additive and off on old hosts. The two
local fixture surfaces are not a build of the Game SDK or a published work.
Verify actual ESM/CJS/IIFE and already-published work compatibility separately,
including a no-DOM host and service-side enforcement. Consume verified producer
packs and independently registered snapshots in Test, with separate
[consumer evidence](contract-index.md#verify-consumer-evidence-test-pilot) for
runtime npm SDK and inline artifacts. No production or phase-two release
depends on this exercise.
