# Mounted Design request assertion v1

Disabled by default. This is a server-to-server protocol on a dedicated, ingress-restricted cloud-api listener. Leave standalone OIDC and the platform's root /auth routes alone. Require exactly one `x-od-design-assertion` on mounted API requests, reject missing, malformed or duplicate credentials before dispatch, and never fall through to dev, bearer, internal-token or cookie authentication. Do not log or reflect credentials. Trusted static workbench frames use a separate unsigned path.

## Wire format

Use the Game verifier model (opengame cb188244, src/auth/game-test/{assertion,boundary,identity}.ts). Compact JWS, at most 4096 ASCII bytes, three canonical unpadded base64url segments. UTF-8 JSON.stringify compact objects, reject duplicates, extra fields, noncanonical encoding and unknown types. Protected header exactly `{alg:"EdDSA",typ:"od-design-test+jwt",kid}`. Ed25519 over ASCII header.payload. Pin kid (1–64 ASCII letters, digits, underscore or hyphen) to an out-of-band SPKI public key. Never follow token key references. Gateway reads a dedicated PKCS#8 PEM private key from an absolute secret mount. Use distinct keys per product and partition. Reject matching Game and Design SPKI fingerprints even under different paths or key identifiers. Rotate by installing the new verifier before switching signer, then retire the old kid after outstanding assertions expire. Remove compromised kids immediately.

| Partition   | iss                            | aud                               | Write Origin                             |
| ----------- | ------------------------------ | --------------------------------- | ---------------------------------------- |
| fixed-test  | od-platform:fixed-test:design  | open-design:fixed-test:cloud-api  | https://apps-test.powerformer.net        |
| shared-test | od-platform:shared-test:design | open-design:shared-test:cloud-api | https://apps.open-design.powerformer.net |
| local       | od-platform:local:design       | open-design:local:cloud-api       | exact configured loopback origin         |

Only accept the configured row, scalar strings. All payload fields below are required, including empty strings.

- `iss`, `aud` as above. Integer Unix seconds `iat`, `exp = iat + 30`, lowercase UUIDv4 `jti`. Pin a signing window [start,end) of at most 86400 seconds. Require now >= start, start <= iat <= now + 2, now < exp <= end. Recheck after body and replay checks.
- `sub` = Motion /auth/me user.appUserId, `wid` = unique active workspace.externalWorkspaceId (AMR workspaceId). Both match `^[A-Za-z0-9_-]{1,128}$`. `role` = lower of account and active workspace roles in viewer, editor, admin, owner order. `scopes` = ordered subset of ["projects:read","projects:write"], read required. Project writes require both and a non-viewer role. POST /auth/logout and PUT /api/workspace/active only require read access. Both require the exact same-origin Origin, even for a viewer. The latter confirms the signed active workspace and never switches it. No other write exception applies.
- `mid` = requested workspaceMemberId matching the same ID grammar or "" if absent. This is a selection constraint only. Reject duplicate or conflicting header/query selections. Any supplied workspaceId must equal wid. Forward x-od-workspace-id and x-od-workspace-member-id when supplied. Cross-check path, query, headers and body with live membership. Never infer membership from mid or grant administrative rights based on role.
- `sid` = unpadded base64url SHA-256 of UTF-8 JSON.stringify([iss,sub,cookie]), cookie being the single validated "om_session=<value>" pair. Opaque session binding only. Never send that cookie to Design.
- `method` uppercase GET, HEAD, POST, PUT, PATCH or DELETE. `target` is the exact raw upstream origin-form path and query, after stripping one outer /api/design. Preserve query order and encoding. For example /api/design/api/design/projects/p?x=1 signs /api/design/projects/p?x=1. Reject ambiguous paths, fragments, overrides and duplicate parameters. `origin` is "" on GET/HEAD (omit upstream Origin), otherwise the exact approved browser Origin above.
- `body` = unpadded base64url SHA-256 over raw transferred body bytes, including empty input for GET/HEAD. No content encoding. `headers` = unpadded base64url SHA-256 over UTF-8 JSON.stringify of an array of header **values** in this exact order, absent values represented by "": content-type, x-od-workspace-id, x-od-workspace-member-id, x-archive-upload-token, x-od-console-intent, range, if-match, if-none-match, idempotency-key. Use trimmed single ASCII values as sent. Reject duplicates. Only allow the archive token on archive routes, verify it separately. Recompute both digests before side effects.

The issuer takes Node's `IncomingMessage.headersDistinct` before header folding. Each bound name may occur at most once. Preserve commas within a single value, including entity-tag lists.

## Replay, authorization and revocation

Authorize before requesting body bytes. After an asynchronous body read, look up the same source cookie again and repeat the permission and workspace checks. Reject a changed subject or active workspace even without an explicit selector. Sign with the refreshed role and scopes only if the request is still authorized and the signing window remains valid.

After verification and before dispatch, atomically consume (iss,kid,jti) across replicas with Redis SET NX EX ceil(exp-now)+5. Replay or invalid assertion returns 401, store failure returns 503. Every retry requires a newly signed request. Keep application idempotency checks.

Like Game, validate the Motion OIDC session on every request. Access only gates site admission. Motion does not expose authUserId or a verified member ID here. Resolve sub through a unique trusted appUserId to authUserId mapping on the Design side, then do an uncached AMR lookup for that subject and wid. Reject unknown or ambiguous mappings. Require active, unrevoked account, exact appUserId, workspaceId, live workspaceMemberId and any supplied mid. Intersect with live role, lifecycle, write access, project ACL, billing and lock-time checks. Use Design's own revocable revision bound to sid, sub, wid and verified membership. Deny stale or revoked revisions and rejoined members using old selections.

Explicit mounted logout revokes the mounted session only. Source logout stops fresh issuance once the source session is invalid. Outstanding assertions have a residual lifetime of at most 30 seconds plus clock skew. This protocol supplies no logout push or long-lived delegation. Revoke mounted records on observed logout or identity change. Keep background operations and private previews requiring continued authority disabled unless an independent live session and membership recheck is available. Never mint a standalone login cookie. Differences from Game include the isolated header, typ, keys and audience, sid, mid, signed header digest, binary bodies, additional methods and Design-specific upstream paths.

## Gateway settings

All are optional as a group and unset by default. Set OD_DESIGN_SIGNING_SITE to the partition above, OD_DESIGN_SIGNING_KEY_PATH to the secret mount, OD_DESIGN_SIGNING_KID to the pinned key identifier and OD_DESIGN_SIGNING_START and OD_DESIGN_SIGNING_END to positive decimal Unix seconds. Only local requires OD_DESIGN_LOCAL_ORIGIN (HTTP localhost or 127.0.0.1 with explicit port). Signing requires the matching cloud router and is incompatible with machine acceptance.
