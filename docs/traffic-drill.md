# Restricted fixed Test traffic drill

This feature is disabled by default and cannot be enabled for production or preview.
The 2026-12-10 Gate 1 approval covers only the fixed Test synthetic drill; Gate 2 is
not approved. The gateway requires the synthetic visitor grant adapter and current
request mock session authority. A non-synthetic request never enters the restricted
sink; an authorized synthetic request lacking a valid grant remains an unknown
denominator row. No request headers, cookies, raw identity or session tokens enter
the sink or database. The ordinary completion event retains only bounded states.

`OD_TRAFFIC_DRILL_ENABLED=1` is a temporary Test-only deployment setting. It requires
`OD_METRICS_PORT=8080` (distinct from the HTTP port) and the explicit
`OD_VISITOR_CONSENT_ENABLED=1` fixed Test origin and synthetic gate settings.
`OD_TRAFFIC_DRILL_WRITER_PASSWORD`, `OD_TRAFFIC_DRILL_GRANT_PASSWORD` and
`OD_TRAFFIC_DRILL_AUTHORITY_PASSWORD` supply separate role credentials;
`OD_TRAFFIC_DRILL_CA` supplies the TLS CA. Connections are pinned to
`od-traffic-drill-db.od-test.svc.cluster.local`, TLS verification on, with bounded
pools and deadlines. No arbitrary database URL, direct table permissions or fallback
store. A owns synthetic signing/hash keys and B owns authority hashes; C mints none.
Single replica is required for RAM-only synthetic keys. A gateway restart invalidates
the drill: stop collection, discard the affected window and delete the store before
any reactivation; do not combine independent process keys under the same epoch.
The DB expiry/deadline and
volume deletion are managed by infra/apps; disable and delete after the scheduled
drill. Existing cluster operator access is accepted solely for synthetic Test and
must be separately restricted and approved before Gate 2.

The bounded counters `od_traffic_drill_records_total{service,result}` record
successful, unknown, duplicate, conflict, expired, revoked or unavailable outcomes.
The successful new-write duration histogram measures completion-to-durable time
including bounded authority resolution. It and the last-write timestamp report
pipeline health, not source completeness or identity counts. Distinct counts and coverage
come only from the restricted aggregate function, per UTC window and key epoch.
Never sum per-minute or cross-epoch distinct counts, or display missing identity as
zero. No IDs or hashes appear in Prometheus, ordinary logs, traces, Sentry or third
parties. No historical identity bridge without separately verified time-bounded
link proof. Current-request account verification is limited to completed
gateway-origin errors; successful or upstream-error synthetic rows can have visitor
coverage but their account state remains unknown. The fixture control path is
excluded from restricted facts; its ordinary routing telemetry is unmatched.
