# Production site routing

This design covers D2–D4 of the December 21 launch. The platform team owns
three independent, persistent gateway controls. Each accepts `0` or `1` and
defaults to off. They are startup settings. This repository supplies no live
values. Production changes require separate owner and company approval.

| Setting                | Enabled behavior                                            | Effect of turning it off                                                                  |
| ---------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `OD_PROD_FULL_SITE`    | Stream unclaimed requests once to the internal OpenGame API | Unclaimed requests get 404 and upgrades are refused while the site listener is configured |
| `OD_PROD_MOTION_MOUNT` | Serve Motion documents, shell, services and discovery       | Return those paths to the unclaimed set                                                   |
| `OD_PROD_GAME_MOUNT`   | Serve Game HTML, the controlled API and Game shell          | Return those paths to the unclaimed set                                                   |

Leaving all three settings absent preserves the original listener, including
OGSD and [standalone delivery](production-app-delivery.md). Explicit zeros
without a production proxy chain or delivery also preserve that listener.
With a chain or staged production delivery and explicit zeros, only probes
remain available. This prevents the generic shell from serving staged products
after rollback. The production listener requires `OD_DEPLOYMENT_ENV=prod` and rejects
lane settings. It accepts only `apps.open-design.ai` for public traffic.
Preview stays on its existing origin. The legacy SPA owns its navigation switch.

Before first traffic and for any shared gateway replacement or rollback, follow
[Shared gateway rotation and rollback](production-app-delivery.md#shared-gateway-rotation-and-rollback).
Check both Game and Motion documents on each Ready Pod before retiring a binding.

## Optional Design and OpenTV API upstreams

With `OD_PROD_FULL_SITE=1`, set either or both internal service origins at startup.
Both default to absent. Each owns its exact path and descendants only.

| Setting                  | Example                                               | Path          |
| ------------------------ | ----------------------------------------------------- | ------------- |
| `OD_DESIGN_UPSTREAM_URL` | `http://opendesign-api.open-design.svc.cluster.local` | `/api/design` |
| `OD_OPENTV_UPSTREAM_URL` | `http://opentv-api.open-design.svc.cluster.local`     | `/api/opentv` |

Use HTTP or HTTPS with a single service name, a Kubernetes name ending in
`.svc` or `.svc.cluster.local`, or a private or loopback IP. A port and a
single trailing slash are optional. Empty values, credentials, paths, queries,
fragments and invalid origins stop startup.

Setting either origin blocks `/api/internal` and its descendants with 403.
On the dedicated Studio gateway these rules apply under `/studio` only after
Router and visitor verification. Strip `/studio` only for a configured API.
Both gateways stream the original query and body, preserve browser and CORS
headers under the existing cookie policy, and force `Cache-Control: no-store`.
Neither gateway rewrites `Location` or `Set-Cookie` headers for these upstreams:
Design and OpenTV APIs do not issue session cookies or in-site relative
redirects; if an endpoint returns an API-relative `Location` (such as an async
job status URL) under `/studio`, the service itself applies the `/studio`
prefix from `X-OD-Public-Origin`. Setting either origin without
`OD_PROD_FULL_SITE=1` has no routing effect and logs a startup warning.
Unconfigured APIs and `/opentv-app` stay with OpenGame, retaining any Studio
prefix. Removing both settings restores the original routing on the ordinary and
production Studio gateways. Fixed Test Studio always blocks its internal API.

## Dedicated same-site Studio gateway

The platform team owns this separate, default-off release. The ordinary
production host and sm Test images cannot enable it at runtime. Build the
Dockerfile `runtime` target for linux/amd64 from a reviewed revision with
`OD_PROD_REMOTE_HOST=1`, `OD_STUDIO_GATEWAY=1` and `OD_PLATFORM_SOURCE=<full SHA>`.
The standard production publisher does not pass the Studio build argument.
Use a separate approved image digest and Helm release `od-platform-gateway-studio`.
Keep the existing `apps.open-design.ai` release unchanged.

| Production runtime setting                                         | Required value for this release                                                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                             | `4173` behind Service port 80                                                                                                                                        |
| `OD_DEPLOYMENT_ENV`                                                | `prod`                                                                                                                                                               |
| `OD_STUDIO_SAME_SITE_ENABLED`                                      | `1` (defaults to `0`)                                                                                                                                                |
| `OD_PROD_FULL_SITE`                                                | `1`                                                                                                                                                                  |
| `OD_PROD_GAME_MOUNT`, `OD_PROD_MOTION_MOUNT`, `OD_ACCOUNT_ROLLOUT` | `0` each                                                                                                                                                             |
| `OD_PROD_PROXY_CHAIN`                                              | ALB CIDRs followed by Cloudflare CIDRs, separated by a semicolon. Separate ranges within each hop with commas.                                                       |
| `OD_STUDIO_SITE`                                                   | JSON with `origin` set to `https://studio-origin.open-design.ai`, `publicOrigin` set to `https://open-design.ai` and `proxyChain` identical to `OD_PROD_PROXY_CHAIN` |
| `OD_STUDIO_SAME_SITE_SIGNING_KEY`                                  | Independent production Secret shared with the production Router, 32 bytes encoded as 64 lowercase hex characters                                                     |

Omit Test, preview, pointer, archive, mounted delivery and
`OD_STUDIO_ROUTER_SIGNING_KEY` settings. The dedicated image refuses to start
without explicit enablement and a valid configuration. For rollback, stop
routing Studio traffic at the Router before retiring the separate release.
Keep the signing key out of Helm values, logs and traces.

### Fixed Test Studio

Use the dedicated Studio build and the production table above with these
changes for a separate Test release. Keep the two-hop proxy contract with
verified Test ALB and Cloudflare CIDRs. The [Fixed Test registry](../registry/fixed-test-site.json)
lists the allowed Studio pairs separately from the ordinary Test host. Each
instance accepts one complete pair. Mixing origins across rows fails startup.

| Test Studio  | `publicOrigin`                                               | `origin`                                                                   |
| ------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Canonical    | `https://open-design.powerformer.net`                        | `https://studio-origin.open-design.powerformer.net`                        |
| Transitional | `https://open-design-all-in-one.open-design.powerformer.net` | `https://open-design-all-in-one-studio-origin.open-design.powerformer.net` |

- Set `OD_DEPLOYMENT_ENV=test`. Omit `OD_TEST_SITE_HOST`, which belongs to
  the ordinary Test listener. Neither Studio mode accepts that switch.
- Set `OD_STUDIO_SITE` to a JSON object with exactly three fields.
  Use both origins from the selected row and the exact `OD_PROD_PROXY_CHAIN`
  string for `proxyChain`.
- Provide `OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY` from an independent Test
  Secret shared only with the Test Router. This required string has no default
  and must encode 32 bytes as 64 lowercase hex characters. Omit
  `OD_STUDIO_SAME_SITE_SIGNING_KEY`. Production requires the production key
  and rejects the Test variable. Either mode rejects the other variable even
  when empty.

After verification, Test Studio denies `/studio/api/internal` and descendants
with 403 even without API overrides. For three-service Fixed Test routing,
set `OD_DESIGN_UPSTREAM_URL=http://opendesign-api.open-design.svc.cluster.local`
and `OD_OPENTV_UPSTREAM_URL=http://opentv-api.open-design.svc.cluster.local`.
Only [configured APIs](#optional-design-and-opentv-api-upstreams) lose the
`/studio` prefix. Other accepted paths, including `/studio/studios/tv`,
`/studio/auth/*` and `/studio/opentv-app/*`, retain it and go to
`http://opengame-api.open-design.svc.cluster.local` (Service port 80).
The gateway sends the Test origin host and Test `X-OD-Public-Origin` on all
three routes.

### Studio Router contract

Send direct GET probes to `/readyz` (ALB readiness) and `/healthz` (liveness)
without `X-Forwarded-For`. All business requests including WebSocket upgrades
require the same v2 HMAC and 60-second clock window as the
Router. Sign the following UTF-8 fields joined with a newline and no final newline
using HMAC-SHA256 and the decoded key. Use `v2`, Unix seconds, a random 16-byte
lowercase hex nonce, method, public origin, gateway origin, raw path with query
and visitor IP. Send `v2.<seconds>.<nonce>.<hex mac>` in `X-OD-Studio-Signature`.
Nonce replay protection is per process, with no shared state across replicas. Send one `X-OD-Studio-Hop: 1`,
`X-Forwarded-Host` matching the selected public host, `X-Forwarded-Proto: https` and the exact
target in `X-Original-URI`. The socket peer must be the ALB. The last
`X-Forwarded-For` entry must be the Cloudflare edge appended by that ALB.
The Router signs the visitor IP from the incoming `CF-Connecting-IP` and sends
it as `X-OD-Studio-Client-IP`. The gateway requires a valid, specified signed
address. It uses earlier X-Forwarded-For entries and the origin-facing
CF-Connecting-IP only for diagnostics.

Keep the proof confidential through the Router, edge, ALB and gateway.
Anyone who obtains a valid proof and can reach the origin through both
trusted hops can reuse it from a different address within the clock window
on a replica that has not seen its nonce. A process restart also loses nonce
history. The MAC binds method, origins, raw target and visitor, but does
not cover the body or cookies. Router proof authenticates the forwarding
decision. Game must still validate sessions, permissions and request bodies.
Do not expose proof headers to browsers or log them.

In production by default, only `/studio` and its descendants reach
`http://opengame-api.opengame.svc.cluster.local:80`. This includes
`/studio/auth/`, `/studio/cloud-api/`, `/studio/motion-api/` and
`/studio/design-api/`. Root APIs and `/studio-assets` are excluded.
The gateway preserves the prefix, raw query, browser cookies and upstream
response, removes Router proof headers and sets Host and X-Forwarded-Host
to `studio-origin.open-design.ai`, X-OD-Public-Origin to `https://open-design.ai`
and X-Forwarded-For and X-Real-IP to the signed visitor.

The Router can keep only `GET /studio/auth/session`, `POST /studio/auth/logout`
and their OPTIONS preflights while pages are disabled. Each request needs its
own signature, independent of earlier navigation. Forward Origin and preflight
headers to Game for its existing origin and credential checks. Return the
upstream CORS decision, force `Cache-Control: no-store` and suppress cache
overrides and preflight max-age. Keep the gateway running until these routes
have drained.

The ExternalSecret reads the JSON property named after the signing variable.
Confirm the approved AWS VersionId against the Router binding and the ESO
version mapping before admitting traffic. Check Ready, successful refresh and
four newly started Ready Pods with the approved digest. Changing the Secret
does not refresh an existing process environment. Verify endpoints, direct
probes, signed requests and unsigned rejection on each replica. On any mismatch
keep the entry closed and recover both sides under the approved rollback plan.

## Request ownership

- Direct probes use gateway `/healthz` without X-Forwarded-For. ALB and rollout
  readiness stay on `/readyz`, which returns 503 during drain. With full-site
  forwarding enabled, proxied requests for `/healthz` and `/motion/_shell/healthz`
  go through the same Host and proxy chain checks as other OpenGame pages.
  With forwarding disabled the gateway still serves liveness checks.
- Motion owns the complete `/motion` segment, including `/motion/_svc`,
  `/motion/_shell`, and its versioned modules. Its only additional routes are
  `/.well-known/oauth-authorization-server/motion/_svc` and
  `/.well-known/oauth-protected-resource/motion/_svc/mcp`.
- Game owns HTML GETs for `/studios/game` and its `explore`, `editor/:id` and
  `play/:slug` routes, using the [OGSD matcher](../registry/ogsd-game.ts).
  Other canonical page requests, including `text-to-video`, `image-to-video`
  and legacy `app` bookmarks, stay with the original OpenGame router.
  The independent asset prefix is `/studios/game/_shell`. Its API
  uses the [method and resource table](../apps/gateway/src/game-oidc-routes.ts)
  with the [mounted restrictions](../apps/gateway/src/ogsd-api.ts).
  The [file routes](game-mounted-api.md#mounted-file-reads) include GETs for raster images under `games/:id/play/`, including
  signed `~t/:token/` paths. As in [OGSD](ogsd-game-mount.md), images pinned
  with `.publication/:publicationId/` accept GET and HEAD.
  The upstream verifies play access. Unlisted
  methods and resources inside `/api/game` fail closed. Neighboring paths
  such as `/api/games` stay with the original site. Non-document requests
  and upgrades on studio pages stay there too.
- Game uses the original `om_*` cookies and `/auth`, including login, callback
  and logout. Motion uses `omm_*` under `/motion`.
- Game billing reads always verify the Game session and check the shell's
  user and active workspace. The gateway forwards only Game credentials.
  With both mounts available, the shell uses
  `GET /motion/_shell/game/api/game/account/billing`. A Motion session cookie
  is optional, but when supplied it must be valid and match the external
  account and workspace. The unprefixed path returns 404 in this mode.
- On paired Game pages, header Pricing reserves a new tab, rechecks identity
  and opens the original same-origin `/auth/upgrade-handoff`. Confirmed guests
  skip billing reads and let OpenGame select the public Pricing destination.
  If the browser blocks a guest tab the same handoff opens in place.
  Signed-in users must also pass a fresh billing check. Their handoff binds the
  external user and workspace. Expired sessions cannot fall back to guest mode.
  The Studio return hint carries only the pathname and single safe navigation
  values. OpenGame validates the return route. Blocked signed-in popups and
  credit top-ups retain the local subscription fallback.
- When Game starts with Motion disabled or Motion fails to start,
  `pairedGame` is false. Only this mode accepts `GET /api/game/account/billing`
  with the Game session alone. The shell keeps checkout and cross-product
  publishing disabled. Publishing always requires both mounts and matching
  sessions. A failed paired request never retries on the standalone path.
- The [internal service pair](../registry/production-services.json) must match
  the enabled entries in the signed delivery registry. Each mount has its own
  registry and release reader. A missing reader, bad service or bad signed
  graph makes that product unavailable. The forwarder needs no product keys.
  Game validates the preview origin against `https://preview.open-design.app`.
  Upload tickets and export redirects require the exact HTTPS origin in `OD_GAME_STORAGE_ORIGIN`.

## Proxy contract

`OD_PROD_PROXY_CHAIN` is required whenever any control is enabled. It has no
default. List one to eight semicolon-separated groups, nearest proxy first.
Each group is a comma-separated list of nonzero IPv4 or IPv6 CIDRs. With an
ALB directly in front of the gateway, the only group is the ALB socket
ranges. With an ingress between them, list ingress ranges first and ALB
ranges second. Include any additional trusted edge in its exact position.
The chain assumes each proxy appends its peer to X-Forwarded-For.

The gateway verifies the socket and each successive trusted hop from the
right. Only the immediately preceding client address can match
`CF-Connecting-IP`. Values further left cannot select a client. A missing
or untrusted proxy still fails closed.

For passthrough-only HTTP and WebSocket requests through an ALB and a
Cloudflare edge, the edge must match both the second configured group and
the [published Cloudflare ranges](https://www.cloudflare.com/ips/) in
`game-full-site.ts`. Review that snapshot when updating the configured
ranges. The ordinary gateway rejects client addresses in the ALB group
or in the second group outside the published Cloudflare ranges with
`proxy_range`. A valid, specified client matching `CF-Connecting-IP` is forwarded
even when it is a Cloudflare exit. Otherwise the ordinary gateway forwards
the verified edge, the last X-Forwarded-For entry used by direct Game
traffic with one trusted hop. Clients sharing an exit or edge can share
a rate limit. The gateway removes incoming IP headers before rebuilding
X-Forwarded-For and X-Real-IP. Near the header limit it may omit the
redundant X-Real-IP on the ordinary host.

Studio uses only the signed visitor after verifying both hops. It never
substitutes the edge. If either the preceding X-Forwarded-For entry or
CF-Connecting-IP is absent, invalid or different from the signed address,
`studio_client_ip_mismatch` records two booleans, `xff_matches` and
`cf_matches`, once per accepted request. Mounted sites and other proxy
topologies retain strict client validation.

`game_cloudflare_client_ip` identifies a forwarded Cloudflare visitor.
`game_unknown_client_ip` includes the failed hop, address class and reason.
A warning with `forwarded` set to `edge` indicates fallback. The reason
distinguishes an invalid client, missing report and conflicting report.

Only proxy chain, visitor address and Studio verification failures count
toward these rejection events. Routing errors and malformed upgrade requests
that return 400 are excluded. Search stderr for
`site_request_rejected` even when HTTP observation is off. This replaces
`game_unknown_client_ip` on rejected requests. Forwarded fallbacks keep
their existing warning. The gateway records the status (400 or Studio 403),
`reason`, `hop`, `hop_class`, optional `cf_report` and a gateway-generated
`request_id`. On the forwarding path this matches `X-OD-Request-Id`.
Studio checks the proxy chain first. After that, `missing_signature` means
no signature header, `invalid_client` indicates missing or malformed visitor
input or a verified unspecified address, and `invalid_proof` covers other
verification failures. The client class describes supplied input only.

Each listener starts a 60-second window on its first rejection. It logs
one sample per status, reason, hop and address class in that window. At
the end, even if traffic stops, it emits one `site_rejection_summary` per
status, reason and hop across all address classes. Sum `total` on summary
events alone for rejection volume. `suppressed` counts requests without
a sample and is already included in `total`. For example, 100 unsigned
requests in two address classes yield two samples and one summary with
`total` 100 and `suppressed` 98. Windows are local to each listener and
a process exit can discard the current window. Neither event includes
a URL, cookie, signature or IP.

With HTTP observation enabled, correlate events by `request_id`. Local
rejection logs include `route_namespace` and `cloudflare_egress` when the
request reaches passthrough routing. A null egress flag means the visitor
could not be corroborated. No raw IP or forwarding header is logged.

Check the actual append behavior and approved ranges before enabling traffic.
Do not use a catch-all range or the Test lane's hop count.

The forwarder pins Host and HTTPS, rebuilds forwarding headers, strips Motion
cookies in both directions and preserves raw request targets, redirects,
separate Set-Cookie lines, ranges and encoded bodies. Uploads, SSE and WebSocket
traffic use the existing streaming listener and shutdown deadline.

## Local verification

Run `pnpm test apps/gateway/src/studio-test-host.test.ts apps/gateway/src/service-upstreams.test.ts apps/gateway/src/studio-upstreams.test.ts apps/gateway/src/production-site.test.ts apps/gateway/src/production-release.test.ts apps/gateway/src/game-full-site.test.ts apps/gateway/src/test-site.test.ts apps/shell/src/session/ogsd.test.ts apps/shell/src/session/test-site.test.ts`.
These use local listeners, simulated services and temporary signing keys.
The matrix covers all eight control combinations. The ordered Test run
keeps one local OpenGame listener alive across gateway restarts, checks
both versioned modules and verifies direct access with the gateway offline.
Live ingress verification,
the original SPA transition and any rollout remain separate work.

## Rehearsal on the ordinary Test host

Platform owns the temporary `OD_TEST_SITE_HOST` string. It defaults to absent.
Remove it at handback by 2027-01-20. With `OD_DEPLOYMENT_ENV=test`, select exactly one host,
`apps.open-design.powerformer.net` or `open-design-all-in-one.open-design.powerformer.net`.
The listener accepts only the selected host for business traffic. Production
rejects this setting. `open-design-all-in-one.open-design.powerformer.net`
supports passthrough-only mode (`OD_PROD_MOTION_MOUNT=0`, `OD_PROD_GAME_MOUNT=0`,
and `OD_ACCOUNT_ROLLOUT` off), forwards Game traffic to
`http://opengame-api.open-design.svc.cluster.local`, and fails startup when
mounted Motion or Game switches are enabled.
Use the [common Test values and rehearsal settings](shared-game-test.md#common-test-values)
on a dedicated gateway. Keep the Test service pair, Game partition, storage
and Motion preview. Set `OD_SHELL_CSP_REPORT_ONLY=1`. Omit the overlay, OGSD,
mount path, exit, Game service, full-site URL and full-site CIDR settings.
Omit local stores, signing, production delivery and PR previews. Use root
`/healthz` and `/readyz`. Supply `OD_PROD_PROXY_CHAIN` with verified Test
ranges in socket-first order, for example `<Test ALB CIDRs>;<Cloudflare CIDRs>`
only when those are the two proxies. Verify the actual XFF chain first.

The three columns are `OD_PROD_FULL_SITE`, `OD_PROD_MOTION_MOUNT` and
`OD_PROD_GAME_MOUNT`. Set all three explicitly on both replicas.

| Step           | Test ingress    | Full | Motion | Game |
| -------------- | --------------- | ---- | ------ | ---- |
| 1 B            | Direct OpenGame | 0    | 0      | 0    |
| 2 Pass through | Gateway         | 1    | 0      | 0    |
| 3 Motion       | Gateway         | 1    | 1      | 0    |
| 4 Both         | Gateway         | 1    | 1      | 1    |
| 5 Game         | Gateway         | 1    | 0      | 1    |
| 6 B            | Direct OpenGame | 0    | 0      | 0    |
| 7 Both         | Gateway         | 1    | 1      | 1    |

B requires an approved external Test ingress change. Restore direct routing
**before** setting zeroes, which leave only probes on the gateway. Stage and
verify each gateway configuration before routing traffic to it. Pin the digest
and wait for both replicas. Record ingress, flags, probes, upstream identity,
fresh documents and versioned modules under each enabled shell, including
`/studios/game/_shell` with Motion off. Check login, paired and standalone
billing, previews, cookies, client IP and WebSocket traffic. Keep direct
rollback available and verify unrelated Test targets at handback.

### S5 recovery with the gateway offline

1. At step 1, save the host-specific Test ingress rule, direct OpenGame
   target, health check and baseline responses. Confirm the operator can
   restore that rule through an independent control plane. Stop if the
   change could touch a shared production ALB or another host.
2. For the approved outage at step 5, capture the failed gateway probe and
   time. Restore only this Test host's saved direct rule from outside the
   gateway. Keep the gateway offline until direct service is verified.
3. Compare fresh requests to `/`, a Game editor link and the login flow
   with the step 1 baseline. Confirm the direct target is healthy at
   `/api/health/ready`. Record the rule and target, recovery time and
   OpenGame request evidence. A gateway probe alone cannot establish B.
4. With ingress still direct, stage step 6 and verify that each gateway
   answers probes and returns 404 for business paths. Stage step 7 on
   both replicas and verify both documents and their versioned modules
   before switching back. Keep ingress direct on any failed check.
