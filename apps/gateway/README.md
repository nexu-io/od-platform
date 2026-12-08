# Gateway

The gateway loads the product registry at startup, publishes its public fields at
`/__od/registry` and forwards product requests. Set `OD_SHELL_DIR` to also serve the built shell
from the same origin. Local development uses Vite's proxy with `OD_SHELL_DIR` unset.

| Environment variable      | Default                                                                            | Purpose                                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                    | `8787`                                                                             | HTTP listener port, an integer from 1 to 65535.                                                                                                                      |
| `OD_REGISTRY_PATH`        | Repository `registry/products.json`, or `/app/registry/products.json` in the image | Registry file. The image includes an empty product registry for smoke tests.                                                                                         |
| `OD_DEPLOYMENT_ENV`       | Unset                                                                              | Only the exact deployment identity `gr-a` can admit PR preview routes. Unknown or missing values disable preview.                                                    |
| `OD_SHELL_DIR`            | Unset, or `/app/shell` in the image                                                | Directory containing the built shell's `index.html` and assets. An empty value disables static serving.                                                              |
| `OD_PRECONNECT_ORIGINS`   | Unset                                                                              | Comma-separated HTTPS origins to advertise in `Link` preconnect headers.                                                                                             |
| `OD_ORIGIN_AGENT_CLUSTER` | Unset                                                                              | Set to `1` to send `Origin-Agent-Cluster: ?1`. All other values leave the header disabled.                                                                           |
| `OD_SHUTDOWN_TIMEOUT_MS`  | `25000`                                                                            | Maximum drain duration in milliseconds. The default leaves five seconds within a 30-second container termination grace period. Set it below the actual grace period. |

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
registry and begins listening. On SIGTERM the gateway marks itself unready before closing
the listener. A readiness request that still reaches it returns 503. In-flight HTTP responses
and SSE can finish during the drain. At the deadline the gateway closes remaining connections
and exits.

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
The gateway reserves `/__od/preview` and the proposed dedicated host
`pr-ui.gr-a.powerformer.net`. This does not provision DNS, an ingress, or a
preview service. The image has no PR preview authorization or asset store yet.

Future preview handlers must be registered through the gateway's `prPreview`
option, not as independent routes. Registration requires the exact deployment
identity `gr-a`, the dedicated host, and independently configured preview
authorization with a server-side signing key. Each preview request must also
match the designated host and pass the supplied verifier. The future verifier
must validate the trusted ingress assertion, PR ACL, signed grant, environment
and audience, and current artifact registration; the registration boundary is
not a substitute for those checks. The gateway reserves the
`od_pr_preview` cookie and `x-od-pr-preview` header and strips both from
ordinary product proxy requests/responses. Future preview-specific proxy
paths must also strip the ingress assertion/cookie before forwarding.

The regular production/test chart must never emit `OD_DEPLOYMENT_ENV=gr-a`
or accept preview configuration, mount a preview secret, assign preview
storage permissions, or expose the preview host. This identity comes from the
deployment, never from a request or the image build. The gr-a-only chart and
native desktop navigation policy must be reviewed with infrastructure and
desktop owners before the preview pilot is enabled. The shell also rejects
startup on the reserved host when a desktop bridge is present; that is defense
in depth, not a replacement for blocking native navigation before preload.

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
