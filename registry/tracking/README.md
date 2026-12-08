# Motion browser tracking schema

`motion-studio.jsonl` and `motion-shell.jsonl` together are a copy of the Studio registry exported by Motion's `tracking/events.ts`.
`motion-source.json` records the Motion commit, SHA-256 of the export and the cloud filters from
`shared/tracking-runtime-config.ts` at the same commit.

To regenerate, check out the intended Motion commit in a separate worktree and run Node with
type stripping. Import `studioEvents` from Motion's `tracking/events.ts`. Sort the entries by
event name in ascending order and serialize each as `JSON.stringify([name, { fields, required }])`
on its own line, with a final newline. Update the SHA-256 of the full sorted export and the source commit. Move
`ui_click`, `surface_view`, `entitlement_refresh_result`, and the seven shell lifecycle/error events tested in
`apps/shell/src/tracking/schema.test.ts` to `motion-shell.jsonl`; copy the remaining entries to
`motion-studio.jsonl`. The shell entries keep billing, campaign, and startup events validated
without loading the full product tracking schema. Also copy and sort `CLOUD_ALLOWED_STUDIO_EVENTS` and `CLOUD_BLOCKED_SURFACE_AREAS` from
the same checkout. The shell test reconstructs the sorted export and compares it to its recorded hash.

The cloud filter sets an additional limit. For example, Motion's cloud list includes
`provider_setup_opened`, which the pinned schema only permits MCP to produce. The shell still
requires the event and its properties to pass the Studio schema.
