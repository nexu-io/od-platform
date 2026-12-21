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
lane settings. By default it accepts only `apps.open-design.ai` for public traffic.
Preview stays on its existing origin. The legacy SPA owns its navigation switch.

Before first traffic and for any shared gateway replacement or rollback, follow
[Shared gateway rotation and rollback](production-app-delivery.md#shared-gateway-rotation-and-rollback).
Check both Game and Motion documents on each Ready Pod before retiring a binding.

## Dedicated same-site Studio gateway

The platform team owns this separate, default-off release. The ordinary
production host and sm Test images cannot enable it at runtime. Build the
Dockerfile `runtime` target for linux/amd64 from a reviewed revision with
`OD_PROD_REMOTE_HOST=1`, `OD_STUDIO_GATEWAY=1` and `OD_PLATFORM_SOURCE=<full SHA>`.
The standard production publisher does not pass the Studio build argument.
Use a separate approved image digest and Helm release `od-platform-gateway-studio`.
Keep the existing `apps.open-design.ai` release unchanged.

| Runtime setting                                                    | Required value for this release                                                                                                                                      |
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

Send direct GET probes to `/readyz` (ALB readiness) and `/healthz` (liveness)
without `X-Forwarded-For`. All business requests including WebSocket upgrades
require the same v2 HMAC and 60-second clock window as the
[Test Router](#optional-same-site-test-router). Use the production public and
gateway origins in that order. Send one `X-OD-Studio-Hop: 1`,
`X-Forwarded-Host: open-design.ai`, `X-Forwarded-Proto: https` and the exact
target in `X-Original-URI`. The socket peer must be the ALB. At the gateway
`X-Forwarded-For` must contain the visitor followed by Cloudflare. The visitor
must match both `CF-Connecting-IP` and the signed `X-OD-Studio-Client-IP`.

Only `/studio` and its descendants reach
`http://opengame-api.opengame.svc.cluster.local:80`. This includes
`/studio/auth/`, `/studio/cloud-api/`, `/studio/motion-api/` and
`/studio/design-api/`. Root APIs and `/studio-assets` are excluded.
The gateway preserves the prefix, raw query, browser cookies and upstream
response, removes Router proof headers and sets Host and X-Forwarded-Host
to `studio-origin.open-design.ai`, X-OD-Public-Origin to `https://open-design.ai`
and X-Forwarded-For and X-Real-IP to the signed visitor.

## Optional Studio origin

The gateway strips client-supplied `X-OD-Public-Origin` on every path, including
legacy hosts and upgrades. Leaving `OD_STUDIO_SITE` absent or setting it to
`0` keeps all Studio routes disabled. The JSON setting requires at least one
of the three site controls above. Production accepts only the exact
`publicOrigin` shown below. The gateway hostname and proxy ranges are examples.

```json
{
  "origin": "https://studio-origin.example",
  "publicOrigin": "https://open-design.ai",
  "proxyChain": "127.0.0.1/32;10.2.0.0/24;10.1.0.0/24",
  "callbacks": {
    "game": "https://open-design.ai/studio/_api/game/auth/callback",
    "motion": "https://open-design.ai/studio/_api/motion/auth/callback"
  }
}
```

The Router must use the dedicated HTTPS origin as Host, overwrite
`X-Forwarded-Host` with the host of `publicOrigin`, set `X-Forwarded-Proto` to `https`
and preserve the exact request target including query in `X-Original-URI`.
The gateway verifies the socket peer first, then consumes `X-Forwarded-For`
from right to left against the remaining trusted ranges. Exactly one client
must remain. The Router must discard untrusted forwarding headers. Writes
require an Origin matching `publicOrigin`. The gateway rebuilds proxy headers
and sets `X-OD-Public-Origin` to that origin only for verified Studio requests
to OpenGame. OpenGame must also verify its immediate proxy. Only exact GET
login and callback paths and Game's `auth/legacy-handoff/complete` allow
cross-site navigation to Studio APIs. Protocol
endpoints for MCP, OAuth and discovery remain on the legacy host.

- `/studio/motion/` and `/studio/game/` use the existing independent mount
  controls. A UUID under `/studio/editor/` goes to the Game editor by temporary
  redirect when mounted and the original video editor otherwise. Other site
  pages require full-site forwarding and stay under `/studio/`.
- `/studio-assets/{product}/` serves hashed shell files and signed product
  releases. OpenGame site files use `/studio-assets/game/{build}/`, reserving
  `assets` and `__od` for the platform. The gateway checks the public
  directory, extension and response media type for each build file. It
  strips credentials and refuses redirects on that route.
- `/studio/_api/{product}/` carries the registry, auth and product requests.
  Motion retains the `/motion-api` suffix. Mounted Game reads `ctx.apiPrefix`
  and falls back to its existing API prefix when absent. Original site APIs
  use `/studio/_api/site/`. This adapter accepts GET and HEAD only on the
  routes in `siteReads` in `apps/gateway/src/studio-site.ts`, plus the
  product library methods in `siteProducts` (list, create, import, update
  and delete under `/motion-api/products`). Send other writes and billing
  requests through the mounted Game API with its ownership checks.
  On sm Test, the site adapter also forwards GET requests for
  `/cloud-api/agent-runtimes`, `/motion-api/github-stars`,
  `/motion-api/design/catalog/templates` and `/motion-api/tracking` to OpenGame.
  It accepts same-origin POST requests only on the tracking path among those four.
  With Game enabled on sm Test, GET and HEAD on
  `/studio/_api/site/motion-api/games/{slug}/play/cover.{ext}` use the mounted
  Game image relay. Slugs contain lowercase letters and digits separated by
  single hyphens. Cover extensions are webp, png, jpg, jpeg, gif and avif.
  The site adapter accepts session cookies from auth responses only.
- Studio Motion allows confirmed signed-out visitors on the home page, in the
  template library (`?templates=1`) and on the assets sign-in page after silent
  sign-in. These pages skip the automatic legacy hand-off. Project links, editor
  and authorization returns still require sign-in. Guest GET and HEAD requests
  for the runtime descriptor, catalog, template posters and previews reach
  Motion without credentials. Only template media may redirect to the
  environment's Motion storage, with status 302.
- Studio Game mounts for confirmed guests after silent sign-in. A miss keeps
  the current Game URL. Only an explicit sign-in starts interactive login.
  Guest catalog and template preview requests omit credentials. Studio also
  accepts anonymous POSTs for random trials and play counts under the Game
  guest policy. Reactions, generation and billing still require a session.
- Game's sign-in hand-off from the legacy host uses GET
  `/studio/_api/game/auth/legacy-handoff/start` and `/complete`, forwarded
  to `/auth/legacy-handoff/*` with `X-OD-Public-Origin`. Its
  `om_legacy_handoff` state cookie keeps the Path
  `/studio/_api/game/auth/legacy-handoff` and reaches only those two routes.
  OpenGame checks `Sec-Fetch-Mode` and `Sec-Fetch-Dest`, which the gateway
  forwards unchanged. The legacy host's `/auth/legacy-handoff` page is ordinary
  full-site forwarding. Request logs record neither query nor fragment.
- Game cookies use Path `/studio` and Motion cookies use
  `/studio/_api/motion`. Each application receives only its own cookies.
  The optional callbacks select each public `auth/callback` URL with an
  optional single provider segment. The gateway supplies the configured URL
  as `X-OD-OIDC-Callback` on auth requests. Provider registration and the
  final login flow require separate integration validation.

### Studio redirects

Only GET requests can receive an external 302. The route and environment
rules live in `apps/gateway/src/studio-redirect.ts`. Both login routes accept
only the registered authorization endpoints on `https://amr-api.open-design.ai`
in production or `https://vela-api.powerformer.net` in Test. Motion's upgrade
handoff may redirect to the provider's one-tap handoff endpoint.

On the sm Test listener, Game also accepts GET
`/studio/_api/game/auth/upgrade-handoff` and POST
`/studio/_api/game/auth/one-tap/challenge`. A same-origin challenge can start
before sign-in and requires the Studio Origin header. The upgrade handoff
requires a Game session verified through Game's `/auth/me` and can redirect
only to Vela's `/api/auth/one-tap/handoff` with a single ticket and status 302.

The Studio Motion shell probes `/studio/_api/motion/session` using Motion's
`/auth/me`. The separate `/studio/_api/motion/auth/session` path goes to the
Motion backend after the session check and preserves its response status.

Game's `auth/legacy-handoff/start` may redirect only to `/auth/legacy-handoff`
on the legacy host (`https://apps.open-design.ai`, or the Test target's host),
by GET 302 without a fragment. Every other destination, including Studio and
other internal paths, is rejected.
Rewritten internal redirects keep an explicitly empty fragment, so a hand-off
that ends with a different account cannot inherit the carried fragment.

Motion preview documents have a separate exception. OpenMotion signs a short-lived
token and redirects the browser to an isolated origin so project HTML runs
outside the authenticated Studio origin. Production uses `https://preview.open-design.ai`.
Cover uses `https://cover-motion-preview.powerformer.net` and sm uses
`https://sm-motion-preview.open-design.powerformer.net`. Only
`/api/projects/:id/preview`, its trailing-slash form and
`/api/projects/:id/preview/comp/*` under `/studio/_api/motion` can redirect
there. The destination must retain the exact upstream path, including the
project and composition. These documents cannot redirect to S3. Bare
`/preview/comp` matches the document handler without triggering isolation,
so it cannot redirect externally.

Other preview files such as `/api/projects/:id/preview/assets/clip.mp4`
can redirect to storage only. Signed file redirects require a listed Motion
media route and the exact regional S3 origin for the current environment.
Production uses
`motionStorage` in [production services](../registry/production-services.json).
Test uses [its own bucket](../registry/game-test-overlay.json). Neither accepts
the other bucket or the global `s3.amazonaws.com` endpoint.
Ordinary pages and callbacks can only redirect internally. The gateway returns
502 without Location for a rejected redirect and logs `studio_redirect_rejected`
without the requested or destination URL.

### Test rehearsal targets

Mounted Test sites require the isolated Test archive, pointer table,
storage and preview settings. `registry/studio-test.json` lists exact HTTPS
origins. Suffix matches and wildcards are invalid. The gateway accepts an
explicit Test origin only with `OD_DEPLOYMENT_ENV=test`. The public origin
determines callback URLs, browser Origin checks, redirects, CSP and the
published registry. Session cookies stay host-only.

On `sm` Test only, state `100` (full site on, both mounts off) uses the
full-site OpenGame proxy for the Router's Studio and Studio asset prefixes.
The registry must contain an empty product list. Omit both delivery entries,
both partitions, the app archive prefix and the DynamoDB pointer settings.
Leave account rollout off. Use the same Game service and Router origins as
the mounted rehearsal. The legacy host stays on its own lane.

Set `STUDIO_CROSS_ZONE=true` on the preview Router. The gateway requires
the cross-zone Worker chain below and the exact forwarded preview host.
It replaces any incoming `X-OD-Public-Origin` with the configured preview
origin. It sets both Host and `X-Forwarded-Host` to the verified gateway
host. Configure that host as OpenGame's `APP_MERGED_SITE_GATEWAY_HOST` and
trust the one gateway hop with `TRUST_PROXY_HOPS=1`.
The raw request target including `/studio`, browser headers, cookies and body
reach OpenGame. OpenGame owns login, session paths, redirects, asset serving
and cache policy. The gateway passes the response through without the
mounted shell, cookie filters or redirect rewriting. Enable OpenGame's
`APP_MERGED_SITE_PASSTHROUGH=true` before directing preview traffic here.

The dedicated Test signing Worker must send one `X-OD-Studio-Signature`.
Its value is `v2.<unix-seconds>.<nonce>.<mac>` with 16 random bytes for the
nonce and an HMAC-SHA256 tag, both lowercase hex. Sign the UTF-8 bytes of
these fields joined with LF, without a trailing LF: `v2`, decimal timestamp,
nonce, method, configured public origin, HTTPS gateway origin and the raw
request target including query, then the unmodified `X-OD-Studio-Client-IP`.
The Router replaces that header using only the original Cloudflare
`CF-Connecting-IP`. Reject missing or invalid addresses. The gateway uses
the signed IPv4 or IPv6 literal as the sole `X-Forwarded-For` and `X-Real-IP`
and removes both private headers. Sign after stripping client signatures and
forward directly to the fixed gateway over HTTPS. Do not expose the signing
service to other Pages previews. The gateway verifies this proof in addition
to the proxy chain and removes it before forwarding to OpenGame.

`OD_STUDIO_ROUTER_SIGNING_KEY` is required only for sm state 100, with no
default. Supply the dedicated Worker's 32-byte key as 64 lowercase hex
characters from the Test Secret. Keep it out of shared preview variables,
values files, logs and request traces. Allow 60 seconds of clock skew.
The replay cache is local to one gateway process and rejects new nonces at
capacity. Transport security still protects streaming bodies and headers.
Studio validates the raw prefix and checks decoded path segments for traversal
without rewriting encoded file arguments such as `compositions%2Fsub.html`.

### Optional same-site Test Router

On sm 100 only, set `OD_STUDIO_SAME_SITE_SIGNING_KEY` on the Test gateway
and on `open-landing-router-test` to a second independent 32-byte secret
encoded as lowercase hex. Leave it unset by default. Keep the preview
key and `OD_STUDIO_SITE.publicOrigin` unchanged. The additional origin
is fixed by `sameSiteOrigin` in `registry/studio-test.json`. It only serves
`/studio` and descendants. The Router signs the same v2 fields using that
origin. The three trusted hops must yield a visitor address matching both
`CF-Connecting-IP` and the signed address, with `X-OD-Studio-Hop: 1`.
The shared cross-zone Worker address is reserved for the Pages route.

Enable the Test Router last, after OpenGame accepts both origins and AMR
accepts the extra callback. Turn off `STUDIO_SAME_SITE_ENABLED` there first
for rollback, then remove the optional gateway secret if retiring this route.

The mounted `sm` target uses the following mapping.

| Field                         | Value                                                  |
| ----------------------------- | ------------------------------------------------------ |
| `OD_TEST_SITE_HOST`           | `opengame-gw-sm.open-design.powerformer.net`           |
| `OD_STUDIO_SITE.origin`       | `https://opengame-gw-sm.open-design.powerformer.net`   |
| `OD_STUDIO_SITE.publicOrigin` | `https://pr-659.open-design-landing-staging.pages.dev` |
| Legacy host                   | `opengame-sm.open-design.powerformer.net`              |
| Game partition                | `game-mount-sm-28c51f5b`                               |
| Motion partition              | `motion-mount-sm-28c51f5b`                             |

The Pages preview makes a [cross-zone Worker subrequest](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests).
For this pair of origins the Router must remove visitor IP headers and let
Cloudflare populate them. Only the sm Studio listener accepts the shared
Worker address `2a06:98c0:3600::103` as the client when both `CF-Connecting-IP`
and the sole client in `X-Forwarded-For` agree, `X-OD-Studio-Hop` is `1`, and
the ingress, ALB and Cloudflare hops validate. All such requests share one IP
for downstream rate limits. This address cannot identify a particular Worker
or visitor. The regular source, origin and session checks still apply.

For mounted delivery the `sm` registration in `registry/rehearsal-targets.json` binds the two service
URLs, Game storage, both preview origins, both pointer partitions and
the Test Orbit application ID. Both archive readers are required. The gateway
refuses a mixed registry even with a mount disabled. The registration carries
no authority to write pointers or register an image. The Cover listener keeps
its existing registry and partitions. The sm Game runtime config, preview URLs,
document metadata and frame policy use `https://preview-opengame-sm.open-design.powerformer.net`.

When Studio is enabled for sm, only the legacy Game mount at
`https://opengame-sm.open-design.powerformer.net/studios/game` publishes
`studioLegacyTest: true` at the top level of its inline and fetched registries.
The shell checks this flag together with the Test overlay, exit origin and
Game shell prefix. The flag is absent from Studio mounts, Motion, Cover,
production and sites with Studio disabled.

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
right. It uses only the immediately preceding client address. Extra values
to the left cannot select the client. Missing, malformed, unspecified,
proxy-range or conflicting CF-Connecting-IP values cause a local 400.
Check the actual append behavior and approved ranges before enabling traffic.
Do not use a catch-all range or the Test lane's hop count.

The forwarder pins Host and HTTPS, rebuilds forwarding headers, strips Motion
cookies in both directions and preserves raw request targets, redirects,
separate Set-Cookie lines, ranges and encoded bodies. Uploads, SSE and WebSocket
traffic use the existing streaming listener and shutdown deadline.

## Local verification

Run `pnpm test apps/gateway/src/production-site.test.ts apps/gateway/src/production-release.test.ts apps/gateway/src/game-full-site.test.ts apps/gateway/src/test-site.test.ts apps/shell/src/session/ogsd.test.ts apps/shell/src/session/test-site.test.ts`.
These use local listeners, simulated services and temporary signing keys.
The matrix covers all eight control combinations. The ordered Test run
keeps one local OpenGame listener alive across gateway restarts, checks
both versioned modules and verifies direct access with the gateway offline.
Live ingress verification,
the original SPA transition and any rollout remain separate work.

## Rehearsal on the ordinary Test host

Platform owns the temporary `OD_TEST_SITE_HOST` string. It defaults to absent.
Remove it at handback by 2027-01-20. Only the literal hostname
`apps.open-design.powerformer.net` with `OD_DEPLOYMENT_ENV=test` opts in.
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
