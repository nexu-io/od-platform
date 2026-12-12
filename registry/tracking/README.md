# Motion browser tracking schema

`motion-studio.jsonl` is a copy of the Studio registry exported by Motion's `tracking/events.ts`.
`motion-source.json` records the Motion commit and SHA-256 of the export.
`legacy-delivery.json` retains the cloud filters from
`shared/tracking-runtime-config.ts` at the same commit.

To regenerate, check out the intended Motion commit in a separate worktree and run Node with
type stripping. Import `studioEvents` from Motion's `tracking/events.ts`. Sort the entries by
event name in ascending order and serialize each as `JSON.stringify([name, { fields, required }])`
on its own line, with a final newline. Copy the export here and update its SHA-256 and source
commit. Also copy and sort `CLOUD_ALLOWED_STUDIO_EVENTS` and `CLOUD_BLOCKED_SURFACE_AREAS` from
the same checkout. The shell test compares the stored export to its recorded hash.

The shell does not import the event table. The old cloud filter remains a delivery policy
for the legacy series and shell events. Products validate their own events.
`billing-fields.json` preserves the optional field policy of shell-generated billing events
for compatibility with the existing analytics ingestion endpoint.
