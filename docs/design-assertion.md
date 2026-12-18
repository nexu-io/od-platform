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
- `sub` = the source session /auth/me user.appUserId, `wid` = unique active workspace.externalWorkspaceId (AMR workspaceId). Both match `^[A-Za-z0-9_-]{1,128}$`. `role` = lower of account and active workspace roles in viewer, editor, admin, owner order. `scopes` = ordered subset of ["projects:read","projects:write"], read required. Project writes require both and a non-viewer role. POST /auth/logout and PUT /api/workspace/active only require read access. Both require the exact same-origin Origin, even for a viewer. The latter confirms the signed active workspace and never switches it. No other write exception applies.
- `mid` = requested workspaceMemberId matching the same ID grammar or "" if absent. This is a selection constraint only. Reject repeated selectors within a channel, including duplicate header lines, query keys and top-level JSON keys. Matching selections across path, headers, query and body are allowed and must agree, including destinationWorkspaceId. The gateway derives mid from the header and query only. A body-only workspaceMemberId leaves mid empty on the wire and is bound by the body digest. Design must verify it against the live AMR member before use. Any supplied workspaceId must equal wid. Forward x-od-workspace-id and x-od-workspace-member-id when supplied. Cross-check path, query, headers and body with live membership. Never infer membership from mid or grant administrative rights based on role.
- `sid` = unpadded base64url SHA-256 of UTF-8 JSON.stringify([iss,sub,cookie]), cookie being the single validated "om_session=<value>" pair. Opaque session binding only. Never send that cookie to Design.
- `method` uppercase GET, HEAD, POST, PUT, PATCH or DELETE. `target` is the exact raw upstream origin-form path and query, after stripping one outer /api/design. Preserve query order and encoding. For example /api/design/api/design/projects/p?x=1 signs /api/design/projects/p?x=1. Reject ambiguous paths, fragments, overrides and duplicate parameters. `origin` is "" on GET/HEAD (omit upstream Origin), otherwise the exact approved browser Origin above.
- `body` = unpadded base64url SHA-256 over raw transferred body bytes, including empty input for GET/HEAD. No content encoding. `headers` = unpadded base64url SHA-256 over UTF-8 JSON.stringify of an array of header **values** in this exact order, absent values represented by "": content-type, x-od-workspace-id, x-od-workspace-member-id, x-archive-upload-token, x-od-console-intent, range, if-match, if-none-match, idempotency-key. Use trimmed single ASCII values as sent. Reject duplicates. Only allow the archive token on archive routes, verify it separately. Recompute both digests before side effects.

The issuer takes Node's `IncomingMessage.headersDistinct` before header folding. Each bound name may occur at most once. Preserve commas within a single value, including entity-tag lists.

## Mounted routes

On fixed-test, shared-test and local, prepend one `/api/design` to these upstream
paths in the browser. For example, use `GET /api/design/api/analytics/config`
for the browser-safe configuration. Every route requires a signed session.
The Test sites also require site admission. No site is enabled by this table.

| Method | Upstream path                                  | Purpose                                                                |
| ------ | ---------------------------------------------- | ---------------------------------------------------------------------- |
| PATCH  | `/api/design/projects/:id`                     | Rename a project with a JSON body containing `workspaceId` and `title` |
| GET    | `/api/analytics/config`                        | Read public browser settings without granting tracking consent         |
| GET    | `/api/design/design-systems`                   | List design systems                                                    |
| GET    | `/api/design/design-systems/:id`               | Read one design system                                                 |
| GET    | `/api/design/design-systems/:id/preview/:page` | Preview a design system page                                           |
| GET    | `/api/design/templates/:id/preview`            | Preview a template                                                     |

Rename uses the same exact Origin, project write scopes, non-viewer role
and post-body authorization check as `PATCH /api/design/projects/:id/visibility`.
Design validates the title and project access. Catalog pages are limited to
`colors.html`, `typography.html`, `spacing.html` and `components.html`.
Only successful HTML responses from the two catalog preview routes allow
same-origin embedding in a script-free sandbox with inline styles and data
images. Pilot and private preview tickets stay off.

## Optional request tracing

On fixed-test, shared-test and local, the gateway copies these optional fields
to the configured Design cloud-api after signing an admitted `/api/design/`
request. Each field must occur once if present. The gateway drops a repeated,
comma-joined or malformed field independently and continues the request.

| Header                                           | Accepted value                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `traceparent`                                    | W3C version `00`, 55 lowercase characters, nonzero 32-digit trace ID, nonzero 16-digit parent ID and two flag digits, all hexadecimal |
| `x-request-id`                                   | 1–128 ASCII letters, digits, dots, underscores or hyphens                                                                             |
| `x-tracert-session-id`, `x-tracert-anonymous-id` | Each accepts the same characters as `x-request-id`, up to 256 characters, nonempty                                                    |

These untrusted values are for correlation only. Exclude them from the v1
`headers` digest, authorization, consent decisions and metric labels. The
gateway keeps its own request ID. It neither echoes these fields nor copies
them to session probes, frame assets or archive reads. It rejects upstream
redirects. Browser clients must attach the fields only to same-origin Design
API calls and omit them on direct requests to presigned storage or preview
origins, which bypass the gateway. Send Tracert IDs only when tracking is allowed.

## Replay, authorization and revocation

Authorize before requesting body bytes. After an asynchronous body read, look up the same source cookie again and repeat the permission and workspace checks. Reject a changed subject or active workspace even without an explicit selector. Sign with the refreshed role and scopes only if the request is still authorized and the signing window remains valid.

After verification and before dispatch, atomically consume (iss,kid,jti) across replicas with Redis SET NX EX ceil(exp-now)+5. Replay or invalid assertion returns 401, store failure returns 503. Every retry requires a newly signed request. Keep application idempotency checks.

Validate the source OIDC session on every request. Fixed Test and local use Motion /auth/me. Shared Test uses Game /auth/me as the owner of om_session. If a second product cookie is present, require the same account and workspace. Access only gates site admission. Neither endpoint exposes authUserId or a verified member ID here. user.id is product-local. Never substitute it, an email address or a client assertion for the AMR subject. Resolve sub through a unique trusted appUserId to authUserId mapping on the Design side, then do an uncached AMR lookup for that subject and wid. Reject unknown or ambiguous mappings. Design can use a unique prior standalone OIDC linkage. First-time users without that record receive 401 until an authoritative AMR reverse lookup or a verified source subject becomes available. Adding a claim requires a coordinated version change. Require active, unrevoked account, exact appUserId, workspaceId, live workspaceMemberId and any supplied mid. Intersect with live role, lifecycle, write access, project ACL, billing and lock-time checks. Use Design's own revocable revision bound to sid, sub, wid and verified membership. Deny stale or revoked revisions and rejoined members using old selections.

A same-origin POST /api/design/auth/logout with a valid readable session forwards a signed POST /auth/logout to revoke the mounted session. It does not end the source session. The gateway does not intercept root logout. Source logout stops fresh issuance once the source session is invalid. Outstanding assertions have a residual lifetime of at most 30 seconds plus clock skew. This protocol supplies no logout push or long-lived delegation. sid is a one-way digest. It cannot reauthenticate /auth/me. Before enabling CheckPlatformSource, require a trusted, authenticated source service that can check the original session binding, expiry, revocation, subject, active workspace, role and scopes on demand. No such interface is available in v1. The v1 gateway returns 404 for preview-token and every pilot/runs path before source lookup or signing. Enabling them requires live source checks and a separate security review. Revoke mounted records on observed logout or identity change. Keep background operations and private previews requiring continued authority disabled unless an independent live session and membership recheck is available. Never mint a standalone login cookie. Differences from Game include the isolated header, typ, keys and audience, sid, mid, signed header digest, binary bodies, additional methods and Design-specific upstream paths.

## Gateway settings

All are optional as a group and unset by default. Set OD_DESIGN_SIGNING_SITE to the partition above, OD_DESIGN_SIGNING_KEY_PATH to the secret mount, OD_DESIGN_SIGNING_KID to the pinned key identifier and OD_DESIGN_SIGNING_START and OD_DESIGN_SIGNING_END to positive decimal Unix seconds. Only local requires OD_DESIGN_LOCAL_ORIGIN (HTTP localhost or 127.0.0.1 with explicit port). Signing requires the matching cloud router and is incompatible with machine acceptance.

## Local composition

### One Vite server for the cloud workbench

Use [the Design development command](app-onboarding.md#develop-design-with-one-vite-server)
with a matching product checkout. Its launcher starts two separate loopback
listeners for mounted cloud-api and a synthetic Motion session. The product
serves its development frame through Vite and owns the disposable database,
OIDC mapping, AMR membership and replay store.

The following shows the launcher inputs. Pass `verifier` to the mounted
listener and use its HTTP origin as `serviceUrl`. Keep the key and session
alive through Vite shutdown, including manifest refreshes.

```ts
import { createLocalDesignKey, startLocalMotionSession } from "@opendesignai/dev-runtime";
import { odDevShell } from "@opendesignai/dev-runtime/vite";

const origin = "http://127.0.0.1:5173";
using key = createLocalDesignKey();
await using motion = await startLocalMotionSession({ origin, appUserId, workspaceId });
const verifier = { partition: "local", localOrigin: origin, keys: [key.verificationKey] };
const plugin = odDevShell({
  manifestPath: "shell/open-design.json",
  entry: "/shell/App.ts",
  home: "/design",
  strictNegotiation: true,
  serviceUrl,
  features: { platformSession: true },
  services: { product: "/motion-api", auth: "/auth" },
  sharedSessionCookies: { motion: "om_session" },
  localDesign: { origin, motionUrl: motion.motionUrl, signing: key.signing },
});
```

- Set Vite to HTTP, `host: "127.0.0.1"`, `port: 5173`, `strictPort: true` and
  `cors: false` for this example. Each origin must include its port and omit
  the trailing slash. Match the browser host exactly, including when using
  `localhost`. Never expose these listeners through a tunnel.
- The local issuer takes only the supplied signing fields. It ignores
  deployment signing variables. The helper creates a fresh Ed25519 pair
  with a four-hour window, a private temporary PKCS#8 file and an SPKI
  verifier key. Restart before fewer than 30 seconds remain. Without
  explicit resource management, call `await motion.close()` and `key.dispose()`
  in shutdown and startup error handlers.
- Use an isolated HttpOnly, SameSite=Strict browser cookie. Strip existing
  cookies before forwarding and map only this run's browser session to
  `motion.cookie` on the server. The double accepts its own Host and the
  exact gateway Host. Match the synthetic `appUserId` and external
  `workspaceId` to the seeded mapping and active membership.
- Motion receives the service prefixes. The gateway signs explicit
  `/api/design/*` requests after stripping one prefix.

### Built shell and frame fixture

Follow the [Design shell fixture instructions](https://github.com/nexu-io/open-design/blob/3952a26388fb072d1e40bcedec5f8d90030c44b5/apps/web/shell/README.md#local-integration-loopback-only)
to build a shell with the local `@opendesignai/design` package and start `serve-local.ts`. Set
OD_REGISTRY_PATH to a file containing the registry below, OD_SHELL_DIR to the
composed shell dist directory and PORT to 8410. Start the gateway with
`node apps/gateway/src/main.ts` and visit http://127.0.0.1:8410/design.

```json
{ "products": [{ "name": "design", "serviceUrl": "http://127.0.0.1:8411" }], "home": "/design" }
```

Leave deployment, Access, signing and archive variables unset. This mode binds
only to loopback and requires a loopback peer and Host. The fixture receives
the full /api/design prefix and a reconstructed forwarded host and protocol.
Cookies, bearer tokens and platform identity headers are stripped. This
checks only shell and frame delivery. The product may show its welcome
page or stop before creating a frame if it requires a session. Neither
outcome verifies the mounted session or cloud data.

### Signed local gateway with a built shell

For a signed local API test, use the mounted cloud-api listener as Design's
serviceUrl, add `"features":{"platformSession":true}` to that product and
include Motion with its loopback serviceUrl for session checks. Configure
the local signing group above and set OD_DESIGN_LOCAL_ORIGIN to the exact
gateway origin. Set the following registry fields so that the shell can load
the account summary and the gateway can check the same session.

```json
{
  "products": [
    { "name": "motion", "serviceUrl": "http://127.0.0.1:8412" },
    {
      "name": "design",
      "serviceUrl": "http://127.0.0.1:8413",
      "features": { "platformSession": true }
    }
  ],
  "services": { "product": "/motion-api", "auth": "/auth" },
  "sharedSessionCookies": { "motion": "om_session" },
  "home": "/design"
}
```

Use a local Motion service or test double serving /motion-api/account/summary
and /auth/me, a local mounted verifier and a test browser session. Keep all
three identities consistent. Set OD_DESIGN_LOCAL_FRAME_ORIGIN to the loopback fixture
origin for frame reads. Without this optional setting the signed local
gateway serves no frame. Never reuse Test keys.

## Opt-in Test gateway

Keep the deployed registry unchanged until separately approved. Configure
the matching serviceUrl and designTestPartition from registry/design-delivery.ts,
enable features.platformSession on Design, include design in appDelivery and
provide the Test archive and pointer readers in docs/test-app-release.md.
Require OD_DEPLOYMENT_ENV=test, the matching signing group, per-site
OD_DESIGN_TEST_ACCESS_ISSUER and OD_DESIGN_TEST_ACCESS_AUDIENCE and no machine
allowlist. Fixed Test requires the fixed Motion service, /motion-api and /auth shell services and om_session.
Shared Test extends the existing OD_TEST_SITE_HOST registry and trusted proxy
chain with Design. Keep the shared Game gateway and its root routes enabled.
The shared shell serves its own assets under /design/_shell.

OD_DESIGN_FRAME_REVISIONS is a comma-separated list of revision=version
pairs of lowercase 64-character hex digests from approved Design artifacts.
Map every retained frame to its immutable Test archive version before
changing either pointer. A revision shared by multiple versions needs one
mapping. The gateway reads frames directly from the archive without cloud
credentials from the browser. Only the pinned index.html permits same-origin
embedding. OD_DESIGN_PREVIEW_ORIGIN optionally adds one canonical HTTPS origin
to the Design document and workbench frame and connection policies. An admitted
shell that can mount Design by SPA navigation also needs these directives on
its initial document. This does not grant preview access.

The shell serves /design and deep links. The gateway strips one /api/design
prefix only for the signed API and forwards the bound headers and optional tracing fields above.
For example, browser /api/design/api/workspace/context maps to
/api/workspace/context. Only allowed method and route pairs are reachable.
No standalone auth flows, dev routes, admin endpoints or agent-changes are
exposed. Redirects and encoded upstream responses fail closed. Do not enable
compression on this internal listener. Before reserving body quota, check
the source session, key window, same-origin requirement, bound headers and
path, header and query selectors. Limit body reads to the shorter of 30 seconds
and the configured upstream timeout. Reject invalid UTF-8 JSON and check the
key window again before signing. JSON is capped at 16 MiB and archive blob
PUTs at 100 MiB. The gateway reserves up to 128 MiB of body quotas per
router before buffering, with additional memory needed for parsing and copies.
