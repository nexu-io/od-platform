# Page performance comparison

Run from the repository root with the repository's Node version. Install the workspace and
Playwright's Chromium once.

```sh
pnpm install --frozen-lockfile
pnpm --filter @opendesignai/e2e exec playwright install chromium
```

Pass one or more named HTTP(S) URLs for already running environments. Choose a selector shared
by the pages if they have a distinct content-ready marker. The default is `body`.

```sh
node e2e/perf/compare.ts \
  --target 'Local=http://127.0.0.1:8787/motion/explore' \
  --target 'Lane=https://gr-a.powerformer.net/motion/explore' \
  --ready-selector main \
  --rounds 3 \
  --out playwright-report/perf
```

Use the routes you want to compare. Each visit is anonymous and follows HTTP redirects. Use public
pages that are available from the host, and keep credentials and tokens out of the input URLs.
The JSON report contains the input URLs and the observed final URLs.

`comparison.md` shows medians per target. `comparison.json` contains the measurement profile,
browser version, host platform, individual visits in their recorded round and position, medians
and sample counts. A missing metric is `null` in JSON and a dash in Markdown. Medians use the
available samples, with the sample count shown when it is below the configured round count.
A failed navigation or unsuccessful document status ends the run with a nonzero exit code.

## Browser measurement

The tool uses one Chromium instance and visits targets sequentially. Each round visits every
target once, rotating the starting target by one position. Every visit uses a fresh browser
context with an empty cookie jar and HTTP cache, with the cache disabled and service workers
blocked. Requests to other origins are allowed so pages can load their dependencies.

The fixed profile is 1280 × 800, DPR 1, `en-US`, dark color scheme, 4× CPU slowdown, and
150 ms network latency with 2.4 Mbps down and 0.8 Mbps up. For comparisons, run on the same host
and Chromium version. Operating-system and server caches retain their own state across visits.

The observation window is 20 seconds from navigation start by default. Set `--observe-ms` to
the same longer window for all targets if pages need more time.

| Metric    | Measurement                                                                                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TTFB      | Navigation Timing's `responseStart` in milliseconds from navigation start.                                                                                                                                                                                                                                                                 |
| FCP       | First Contentful Paint within the window.                                                                                                                                                                                                                                                                                                  |
| LCP       | Last Largest Contentful Paint candidate reported within the window.                                                                                                                                                                                                                                                                        |
| CLS       | Maximum layout-shift session score within the window. Sessions split at a 1-second gap or a 5-second span. Shifts after recent input are excluded.                                                                                                                                                                                         |
| TTI proxy | The later of the first animation frame with a visible, nonzero-size element matching `--ready-selector` and the last observed long-task end, plus 500 ms. If the selector never becomes visible or the 500 ms extend beyond the window, the sample is unavailable. This estimates main-thread readiness without exercising an interaction. |

## Optional gateway process sample

For a local Node gateway, preload the probe when starting the gateway. It exposes cumulative
process CPU time and RSS through a Unix socket on the same machine. Use a private temporary
directory and a dedicated gateway process for each target you want to sample. For example,
start a built gateway with its usual configuration in one terminal.

```sh
probe_dir="$(mktemp -d /tmp/od-perf.XXXXXX)"
printf '%s\n' "$probe_dir/gateway.sock"
OD_PERF_GATEWAY_SOCKET="$probe_dir/gateway.sock" \
  node --import ./e2e/perf/gateway-probe.ts apps/gateway/dist/main.mjs
```

In the comparison command, add `--gateway 'Local=/tmp/od-perf.ABCDEF/gateway.sock'` using the
printed socket path and the matching target name. Remove the temporary directory when the
gateway has stopped. Use a direct document URL without redirects for process sampling.

After the browser runs, the tool warms each opted-in gateway with 8 document requests and sends
64 measured requests in 8 batches of 8. It requests HTML and reads each response body in full.
CPU per document is the process CPU increase over the measured requests divided by 64. Peak RSS
is the highest sample taken before the workload and after each batch. Other work on the sampled
process affects both readings. Browser throttling applies only to browser visits.

## Self-test

```sh
node e2e/perf/smoke.ts
```

The smoke test runs the CLI against a local static fixture and checks the visit order, browser
metrics, TTI proxy, gateway request counts and process metrics, and both report formats. It is run
on demand outside the default browser CI suite.

## Validate Motion cold visits

For the Motion weak-network acceptance run, keep the formal runner's JSONL observations,
matching independent artifact and remote host. Use the release digest recorded before
the run (`candidate.release` in its `builds.json`). From the repository root run

```sh
node scripts/check-motion-samples.ts samples.jsonl .compose/motion-release \
  .compose/remote-shell "$(jq -r .candidate.release builds.json)"
```

The checker accepts schema 1 and requires seven successful cold visits per mode
(`b4` and `candidate`), engine (Chromium and WebKit) and scenario (guest Explore,
signed-in Explore and direct Editor). It reports failed attempts separately. It checks
browser timings and proxy transfers for cold shell scripts, static route modules
and route styles. It verifies the remote host metadata, hashes the observed release
files on disk, and rejects fallback loads in B7 and remote loads in B4. A lazy
request still pending when observation ends cannot satisfy a required transfer.
Use the archived verifier and matching build outputs for historical runs without
these observations. The general page comparison above has a different report format.
