# Gateway

The gateway loads the product registry at startup, publishes its public fields at
`/__od/registry` and forwards product requests. Set `OD_SHELL_DIR` to also serve the built shell
from the same origin. Local development uses Vite's proxy with `OD_SHELL_DIR` unset.

| Environment variable            | Default                                                                                | Purpose                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                          | `8787`                                                                                 | HTTP listener port, an integer from 1 to 65535.                                                                                                     |
| `OD_REGISTRY_PATH`              | Repository `registry/products.json`, or `/app/registry/products.json` in the image     | Registry file. The image includes an empty product registry for smoke tests.                                                                        |
| `OD_DEPLOYMENT_ENV`             | Unset                                                                                  | Only `test` and `gr-a` can admit configured PR preview routes. Unknown or missing values disable preview.                                           |
| `OD_PROD_HTTP_OBSERVATION`      | Unset (off)                                                                            | Only `1` in `prod` enables [identity-free HTTP observation](../../deploy/README.md#gateway-http-observation). Fixed Test already observes requests. |
| `OD_METRICS_PORT`               | Unset (off)                                                                            | Decimal port distinct from `PORT` for the observer's independent metrics listener. Production defaults to IPv4 loopback.                            |
| `OD_PROD_OPS_POD_IP`            | Unset                                                                                  | Production only. A non-wildcard IPv4 Pod address selects the ops-only listener.                                                                     |
| `OD_PR_PREVIEW_CONFIG`          | Unset (off)                                                                            | Test/gr-a only: path to the reviewed preview service configuration. Ignored elsewhere.                                                              |
| `OD_PR_PREVIEW_ROLE_ARN`        | Unset                                                                                  | Dedicated preview S3 IRSA role, distinct from the stable archive and pointer reader roles. Required for a configured S3 preview store.              |
| `OD_SHELL_DIR`                  | Unset, or `/app/shell` in the image                                                    | Directory containing the built shell's `index.html` and assets. An empty value disables static serving.                                             |
| `OD_PRECONNECT_ORIGINS`         | Unset                                                                                  | Comma-separated HTTPS origins to advertise in `Link` preconnect headers.                                                                            |
| `OD_ORIGIN_AGENT_CLUSTER`       | Unset                                                                                  | Set to `1` to send `Origin-Agent-Cluster: ?1`. All other values leave the header disabled.                                                          |
| `OD_HTTP_KEEP_ALIVE_TIMEOUT_MS` | `3660000`                                                                              | Idle HTTP connection lifetime in milliseconds. Must exceed the 3600000 ms ALB timeout and leave 10000 ms below the Node timer limit.                |
| `OD_HTTP_HEADERS_TIMEOUT_MS`    | Keep-alive plus `10000`                                                                | Time to receive headers in milliseconds. Must exceed the keep-alive timeout.                                                                        |
| `OD_HTTP_REQUEST_TIMEOUT_MS`    | `0`                                                                                    | Total time to receive a request in milliseconds. Zero allows long uploads. A positive limit must cover the header timeout.                          |
| `OD_SHUTDOWN_DELAY_MS`          | `10000` only with full-site forwarding and both shutdown variables unset, else `0`     | Non-negative integer milliseconds to keep serving after readiness fails on SIGTERM. Zero closes the listener immediately.                           |
| `OD_SHUTDOWN_TIMEOUT_MS`        | `60000` only with full-site forwarding and both shutdown variables unset, else `25000` | Maximum drain duration in milliseconds. Set it below the actual grace period.                                                                       |

For example, set `OD_PRECONNECT_ORIGINS=https://assets.example.com,https://preview.example.com`.
Use HTTPS origins with an optional port and trailing slash. The gateway trims whitespace
around each entry, normalizes it to an origin, and rejects empty entries, paths, queries,
fragments, and userinfo at startup. An unset or blank list disables preconnect.

These settings apply only to responses serving the shell's `index.html` on GET or HEAD.
Each configured origin gets a `Link` value of `<origin>; rel="preconnect"; crossorigin`.

The same responses carry the document security headers `Content-Security-Policy-Report-Only`
(`OD_CSP_REPORT_ONLY`), `Permissions-Policy` (`OD_PERMISSIONS_POLICY`),
`Cross-Origin-Opener-Policy` (`OD_CROSS_ORIGIN_OPENER_POLICY`), `Referrer-Policy`
(`OD_REFERRER_POLICY`) and `X-Content-Type-Options` (`OD_CONTENT_TYPE_OPTIONS`). Each variable
replaces its header's default value and a blank value leaves the header out. Values must be
printable ASCII on one line for the gateway to start. The defaults are in
[the shell guide](../../docs/shell.md#gateway-response-headers).

## Opt-in response headers

`OD_RESPONSE_HEADER_HOSTS` is a comma-separated list of approved, non-embeddable DNS
hostnames. It defaults to empty in every environment. Use exact names without schemes,
ports, wildcard labels or paths. Keep isolated playback and business embedding origins
off this list. Ingress must validate the requested host before forwarding traffic.

On matching hosts the gateway sets `nosniff` and defaults to
`strict-origin-when-cross-origin`. Login, PR preview, query-bearing and cookie-setting
responses use `no-referrer`. Documents, sensitive responses, errors and private APIs
use `private, no-store`. Documents, identity routes, PR previews, APIs, errors and
preflight responses get `X-Frame-Options: DENY` and a report-only framing policy.
The shell's silent sign-in completion and recognized fixed Test Design frames use
`SAMEORIGIN` and report `frame-ancestors 'self'` unless already denied.
Existing enforced policies stay intact. Public campaign validators and immutable
asset caching remain available.

Direct HTTPS responses have an HSTS floor of 300 seconds. The gateway ignores
forwarding headers for this decision. When TLS terminates at the edge, including
with the HTTP listener in this repository, the edge owns HSTS on HTTPS, including
redirects, cache hits and edge errors. Check there for exactly one header and retain
stronger existing policies. Removing a host stops the rollout but cannot clear
an HSTS policy already cached by clients.

### Desktop work pages

Keep both sites off until the gateway, OpenGame and
[OpenDesign desktop](https://github.com/nexu-io/open-design/pull/10173)
agree on the routes below and each public exit has been verified separately.

| Listener | Exact public homepage            | Required request path                                                                                                                                               |
| -------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apps     | `https://apps.open-design.ai/`   | Cloudflare → public ALB → Apps full-site gateway → OpenGame. Require the trusted two-hop chain and matching Cloudflare client report.                               |
| Studio   | `https://open-design.ai/studio/` | Cloudflare → landing Router → Studio origin through Cloudflare and ALB → dedicated Studio gateway → OpenGame. Require a valid Router proof for the original target. |

Platform owns two persistent startup settings. With `OD_DESKTOP_PRIVILEGE`
absent or `0`, the gateway ignores `OD_DESKTOP_WORK_PAGES` and preserves existing
forwarding, including untrusted header values. Only a production full-site
relay with both product mounts off accepts `1`. Set
`OD_DESKTOP_WORK_PAGES=<public homepage>,<home SHA-256>,<work SHA-256>`
with the exact URL above and two 64-digit lowercase hex digests, in that
order, without spaces. There are no defaults. Pin the homepage independently
from the shared work template. A different template receives no marker.

The work digest applies only to these OpenGame catalog paths. Compare raw
paths exactly, ignoring the query for lookup. The existing navigation filter
still excludes downloads and raw responses. Never log query values.

| Apps                           | Studio                                |
| ------------------------------ | ------------------------------------- |
| `/create/text-to-image`        | `/studio/create/text-to-image`        |
| `/create/image-edit`           | `/studio/create/image-edit`           |
| `/create/remove-background`    | `/studio/create/remove-background`    |
| `/create/image-blend`          | `/studio/create/image-blend`          |
| `/create/relight`              | `/studio/create/relight`              |
| `/create/text-to-video`        | `/studio/create/text-to-video`        |
| `/create/image-to-video`       | `/studio/create/image-to-video`       |
| `/create/video-camera-control` | `/studio/create/video-camera-control` |
| `/create/video-multi-shot`     | `/studio/create/video-multi-shot`     |
| `/design/text-to-image`        | `/studio/design/text-to-image`        |
| `/design/image-edit`           | `/studio/design/image-edit`           |
| `/design/remove-background`    | `/studio/design/remove-background`    |
| `/design/image-blend`          | `/studio/design/image-blend`          |
| `/design/relight`              | `/studio/design/relight`              |
| `/cinema/text-to-video`        | `/studio/cinema/text-to-video`        |
| `/cinema/image-to-video`       | `/studio/cinema/image-to-video`       |
| `/cinema/video-camera-control` | `/studio/cinema/video-camera-control` |
| `/cinema/video-multi-shot`     | `/studio/cinema/video-multi-shot`     |

An enabled relay strips all request and upstream copies of
`X-OD-Desktop-Privilege`, including upgrades. An existing copy on either side
disqualifies the response. Only an exact top-level GET navigation with HTML
accepted can qualify. The relay asks for an uncached identity response and
checks all bytes before sending exactly one `X-OD-Desktop-Privilege: studio-v1`.
Conditional requests, preloads, cache indicators, redirects, downloads and
template mismatches receive no marker.

#### Enable one site at a time

1. Keep desktop acceptance closed. Obtain owner and company approval before
   deploying or changing any live setting. Record the site, gateway revision,
   both reviewed template digests, edge rules and matching signed client policy.
2. **OpenGame** must supply a stable, isolated work page with trusted scripts
   and separate user content, previews and shares. Review the actual release
   artifact and compute SHA-256 over its exact unencoded HTML bytes. Require
   status 200, one `text/html` field (optional UTF-8 charset), fixed length
   from 1 byte to 1 MiB and no transformations. Re-review every template change.
3. **Cloudflare** must enforce HTTPS and the original host and target, reject
   client-supplied markers, bypass all document caches and purge stale variants.
   Verify that alternate origins, workers, redirects and error pages cannot add
   or replay a marker. Disable HTML rewriting. **Studio Router** must also sign
   the original request, preserve navigation metadata, avoid redirect following
   and caching, and pass only a single valid gateway marker on the exact route.
4. With the client still closed, configure both approved pins and switch on that
   site's gateway, then restart its replicas. Repeat fresh main-frame loads at
   the homepage and every work URL, with and without a query. Inspect raw headers and the decoded body. Require
   the reviewed digest, one HTML field, exactly one marker,
   `Cache-Control: no-store`, no validators or CDN overrides and no cache hits. Confirm the
   other site remains unchanged.
5. Check forged and repeated fields, unlisted paths, frames, HEAD,
   conditional requests, cached replies, redirects, errors and a changed
   template in controlled fixtures. Require zero markers. On Studio also
   verify unsigned and replayed Router requests fail. Stop on any discrepancy.
6. Allow desktop acceptance for that site only after verifying signed admission,
   the active account and workspace, and the final network response bound to
   the original request, window, main frame, loader, partition and URL. Reject
   cached, service-worker-controlled, synthetic or unverifiable documents.
   Repeat the checks independently for the other site.

The marker identifies a reviewed shell. The homepage is an entry point only.
Never add it to `privilegedDocuments` or grant reports or other native abilities
there. The signed `reportDocuments` policy can cover up to 36 work URLs.
On same-document navigation, keep the evidence bound to the same loader and
main frame. Recheck the current path on every report, close the channel when
leaving the list and allow reopening on return. Discard evidence on reload,
document replacement, account change or crash. The desktop must verify task
completion separately.

#### Disable or roll back

Revoke desktop acceptance for the site first and invalidate active grants.
Suppress the marker at the edge, set `OD_DESKTOP_PRIVILEGE=0` or unset it,
remove both pins and restart all affected replicas. Purge any stale variants.
Verify the public response has no marker and the desktop rejects the page
even with an injected header. The gateway change can then be reverted alone.
Keep acceptance closed throughout a rollback or template replacement.

## Routing and cache behavior

| Request                                                                                         | Result                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Health, readiness and public registry                                                           | Gateway JSON, including for HTML navigation requests.                                                                                           |
| Product API or migration route, including MCP, OAuth and OAuth well-known metadata              | Product response, or the existing JSON error for a disabled product.                                                                            |
| Existing shell file on GET or HEAD                                                              | Static file. Vite's hashed assets under `/assets/` use `public, max-age=31536000, immutable`. HTML uses `no-store`. Other files use `no-cache`. |
| Unmatched extensionless page URL on GET or HEAD                                                 | `index.html` with `Cache-Control: no-store`, regardless of `Accept`.                                                                            |
| Missing static files, unhandled `/__od/` or `/.well-known/` paths, and other unmatched requests | 404.                                                                                                                                            |

After looking for a real shell file, the gateway treats `/assets` and single-segment asset
bookmarks such as `/assets/<uuid>` as pages. The bookmark segment
uses letters, digits, underscores, tildes or hyphens. Build URLs and their cache policies are
independent of this fallback.

The migration routing table in `../../registry/migration.json` forwards Motion's static and runtime
paths before serving shell files. The root favicon belongs to Motion during migration. A
shell-specific icon can use a dedicated asset URL.

When `/mcp` goes through the gateway, the edge or Ingress must allow only configured public
hosts and pass the public `Host` through unchanged. The gateway forwards that authority to
Motion and rebuilds `X-Forwarded-Host` from it. Set Motion's `APP_PUBLIC_ORIGIN` to the matching
public origin. With production API-direct routing, the Ingress sends `/mcp` straight to Motion,
bypassing the gateway's Host forwarding.

`/healthz` is the liveness probe. `/readyz` returns 200 after the gateway validates the
registry and begins listening. On SIGTERM readiness immediately returns 503. During
`OD_SHUTDOWN_DELAY_MS` the gateway still serves business requests, upgrades and liveness
probes while the load balancer removes the target. It then closes the listener and
allows in-flight responses to finish for up to `OD_SHUTDOWN_TIMEOUT_MS`. Repeated
signals leave both deadlines intact. At expiry it closes remaining connections,
including SSE, downloads and upgraded sockets. Clients may need to reconnect.

With `OD_PROD_FULL_SITE=1` on Test or production and neither shutdown variable set,
the chart's 15-second preStop keeps the listener open while target removal begins.
After SIGTERM the gateway serves for another 10 seconds, then closes idle connections
and drains active requests for up to 60 seconds. This leaves 20 seconds for exit
within the chart's 105-second grace period. Setting either shutdown variable keeps
the original defaults for the other (zero delay or 25-second drain). A positive
delay requires delay plus timeout at most 85000 ms.

The listener outlives the Test and production ALBs' 3600-second idle timeout.
Update its timeout first if that limit increases. For HTTP(S) forwards to Game,
the gateway retires free upstream sockets after at most three seconds, ahead of
Game's five-second idle timeout even when a proxy omits the Keep-Alive hint.
Ordinary pooled requests get ten seconds for DNS and connection setup. The
three-second free socket limit applies after a request completes.
Active Game requests and upgraded sockets retain their one-hour inactivity limit.

For bodyless GET and HEAD navigations accepting HTML with `Sec-Fetch-Dest: document`
and `Sec-Fetch-Mode: navigate`, each attempt allows two seconds to connect. A
connection timeout returns 504. Only a reused socket that resets, breaks during
a write, or closes before response headers triggers one immediate retry on a
fresh connection. A transport failure on the retry returns 502. HTTP error
responses pass through. Slow headers never trigger a retry. Active requests keep
the same one-hour inactivity limit on both fresh and reused connections.
There is no total elapsed-time limit. A silent reused connection can wait for
the client to give up or the inactivity timeout to fire, even if a fresh socket
would work. This avoids duplicating slow upstream work.
The navigation policy excludes event streams, WebSocket upgrades, range requests,
API paths, export and download paths, ZIP files and requests with `download` or
`raw` query keys. Firefox can send
the same navigation headers for download links. The `game_document_interrupted`
warning records the reason, socket, phase and retry decision. Completion logs
describe the final attempt and include total elapsed time across both attempts.

When metrics are enabled, `od_game_document_slow_headers_total` counts each
navigation attempt still waiting for headers five seconds after sending the
request, split by `upstream_socket` (`new` or `reused`). This measurement does
not terminate or resend requests. `od_game_document_retry_delay_seconds`
records the time from the start of forwarding to the actual retry in the
gateway's duration histogram buckets.

### Game full-site forwarding diagnostics

The gateway adds a fresh `X-OD-Request-Id` to each full-site response, including
local errors and WebSocket handshakes. A downstream cache may replay a stored ID.

With HTTP observation enabled, search for that value in `request_id` on
`http_request_completed`. Use `game_forward` for upgrades and errors rejected
before the HTTP listener runs. For time-based searches use `request_started_at`
and `timestamp`. The gateway checks the format of `cf_ray` and the Root and Self
identifiers in `alb_trace`. Clients may supply these headers. Use them as hints
only (`edge_ids_verified: false`). A parser rejection such as 431 can lack both.

Production requires `OD_PROD_HTTP_OBSERVATION=1` for these diagnostics. With the
switch off, forwards retain their original `game_forward` fields and interruption
warnings. There are no new early rejection logs, request IDs in logs, edge
identifiers, upstream retry or duration fields, or drop summaries.

- `termination_reason` records the first observed interruption. Values are
  `downstream_closed` (browser or intermediary), `upstream_connect_error` (before TCP
  or TLS establishment), `upstream_error` (after connection), `drain_timeout` (forced
  shutdown) or null. A completed 502 can still indicate an upstream failure.
  Forced shutdown also marks other unfinished HTTP completion events.
- `upstream_phase` records `connecting`, `sending_request`, `waiting_headers` or
  `headers_received` at interruption or completion. `upstream_socket` is `unassigned`,
  `new` or `reused` according to the Node HTTP client.
- `upstream_header_wait_ms` runs from connection and request flush (whichever is
  later) until headers or interruption. It is null if this wait never began.
- `upstream_status` is the final HTTP status from Game or null if no reply arrived.
  `upstream_duration_ms` measures time across attempts until headers or failure.
  `upstream_retried` indicates whether another attempt started. `duration_ms`
  includes response streaming.

Use these fields together. A null `upstream_status` and the legacy `error_origin`
alone cannot identify which peer closed first. Upgrade logging covers the handshake
only.

With observation disabled, the gateway keeps writing every original forward log
through `console.log` even under backpressure. A stalled reader can still cause
unbounded accumulation in that mode.

With observation enabled, the gateway stops submitting completion lines when
stdout signals backpressure and resumes on drain. It drops subsequent ordinary
completions and reserves 64 KiB for errors, interruptions and retries, counting
UTF-8 bytes including newlines.
Requests do not wait for drain. The metrics endpoint reports stdout plus reserved
bytes in `od_http_completion_log_queue_bytes` and cumulative drops by priority in
`od_http_completion_log_dropped_total`. When observation is enabled, a
`completion_logs_dropped` event summarizes losses after each recovery. Metrics
and summaries omit request identifiers.

### Legacy Motion API

A registered product owns its `/api/<product>/*` paths. During the Motion migration, the gateway
forwards unregistered `/api/<segment>` paths to Motion only when the first segment appears in
[`migration.json`](../../registry/migration.json). Other paths under `/api` return a JSON 404 with
`error: "product_disabled"`. The gateway rejects registry entries that claim a listed segment.

Delete the list and its forwarding rule after Motion's clients and callbacks move to
`/api/motion/*`. See [the migration guide](../../docs/motion-migration.md#legacy-api) for how
to update the list.

## PR frontend preview boundary

PR frontend preview is distinct from Motion's existing work preview services.
The reserved host namespace and `/__od/preview` never fall through to the
stable application. Only exact deployment identities `test` and `gr-a` may
activate the separately configured PR service. Production, staging and unknown
deployments never read preview configuration or register preview handlers.
For the publish/status/revoke protocol, trust inputs, private storage, Access
binding and rollout prerequisites, see [PR frontend preview](../../docs/pr-preview.md).

## Run the container locally

Run from the repository root.

```sh
docker build --tag od-platform-gateway:local .
docker run --rm --name od-platform-gateway --stop-timeout 30 -p 127.0.0.1:8787:8787 od-platform-gateway:local
```

From another terminal, check the probes, an HTML deep link and the public registry.

```sh
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8787/readyz
curl -fsSI -H 'Accept: text/html' http://127.0.0.1:8787/motion/explore
curl -fsS http://127.0.0.1:8787/__od/registry
docker stop od-platform-gateway
```

For an environment registry, mount a readable JSON file into the container and set
`OD_REGISTRY_PATH` to its container path. The image runs as the `node` user and listens on
port 8787 by default. Configure the probes and termination grace period in the deployment.

### Fixed Test Game session

Leave all four settings unset for anonymous delivery. The gateway accepts the complete set
only in Test on partition `game-mount-1214` with the pinned Game and Motion services and
the Motion `om_session` binding. The catalog and protected routes accept direct TLS or a single
`X-Forwarded-Proto: https` header from a Test load balancer peer in the
[registered ingress subnets](../../registry/game-session.json). These match the fixed Test
gateway's `albIngressCidrs` in infra/apps. Health, external feed and runtime directory
requests use the anonymous proxy regardless of the browser session or ingress protocol.

| Setting                    | Default | Meaning                                                                           |
| -------------------------- | ------- | --------------------------------------------------------------------------------- |
| `OD_GAME_SIGNING_KEY_PATH` | Unset   | Absolute path to the read-only Ed25519 PKCS#8 PEM mount                           |
| `OD_GAME_SIGNING_KID`      | Unset   | Unique key ID for this window, 1–64 ASCII letters, digits, underscores or hyphens |
| `OD_GAME_SIGNING_START`    | Unset   | First allowed signing time in integer Unix seconds                                |
| `OD_GAME_SIGNING_END`      | Unset   | Latest allowed expiry in integer Unix seconds, at most 24 hours after start       |

Both replicas read the same immutable window at startup. Enable the verifier first and remove
gateway signing first at rollback. When configured, the gateway rejects protected traffic outside
the window, including a catalog request with a stale session. Anonymous delivery continues for
health, external feed, runtime directory and the catalog without a session. The published bookmark
preview remains available only in the original unsigned configuration.
