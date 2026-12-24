# Server-side flow rollout

Import `parseSettings` and `decide` from `@opendesignai/contracts/rollout` in a Worker
or Node 20+. The caller owns authentication, freshness, revision ordering and retries.
Compare revisions as BigInt. Pass only a trusted response decoded as JSON. When no
trusted configuration exists, keep the old flow and a null revision.

```ts
const rule = parseSettings(settings, flowId, { unit: "operation" });
const group = dnt || gpc ? null : operationRef.toLowerCase();
const decision = await decide(rule, flowId, "operation", { group, list: testerId }, Date.now());
```

Validate the operation UUID before lowercasing it. Use a fresh UUID for each click,
keep its first decision through retries and pass a separate tester ID for list checks.
For workspaces supply `{ unit: "workspace", isListId }` with the service's workspace
ID validator and use the verified workspace ID for both inputs. Use the same flow
and unit for parsing and deciding. Never use a decision to grant permissions.

The envelope has exactly `schemaVersion: 1`, a decimal string `revision` and a
`rules` object keyed by flow ID. An invalid envelope returns `rule_invalid` with
a null revision. A missing or malformed entry affects only that flow and retains
the revision. Each rule requires all six fields and accepts no others.

- `rolloutId` is a nonblank batch ID. Keep it stable while increasing traffic.
- `stopped` is boolean. `endsAt` is a UTC timestamp ending in Z with optional
  millisecond precision. Parsing converts it to milliseconds.
- `include` and `exclude` each hold up to 50 IDs. Operation lists use 32 lowercase
  hexadecimal digits per tester ID.
- `percentage` accepts 0, 20 and 100 for operations. Workspaces also accept 50.

Stopped and expired rules select old before any list checks. Exclusion wins over
inclusion. Full rollout precedes the missing-group fallback. Otherwise the UTF-8
JSON array of flow ID, batch ID, unit and group is hashed with SHA-256. Compare
the first unsigned big-endian 32 bits scaled to [0, 100) strictly below the threshold.

`rolloutVectors` contains six portable cases for the decision algorithm. Use the
supplied times and revision, empty lists and `stopped: false`. The 50% examples
exercise the algorithm directly, outside the operation configuration policy.
