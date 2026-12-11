# Test mock preview publisher

Release admission also requires [verified artifact provenance](artifact-provenance.md).

Only from reviewed main, run `python3 scripts/preview/publish-envelope.py --help`.
Register the exact PR/SHA pair in the reviewed lifecycle allowlist before signing.
Use the main `pr-preview-build.yml` dispatch and immutable `od-frontend-preview`
artifact ID, healthy fixed Test digest with `sha256:` prefix, approved gateway
config, and exact Cloudflare Access app JSON read-back excluding its top-level
`created_at` and `updated_at`. Keep the Ed25519 signing key private (0600).
The output is a private envelope for the `od-app preview publish` command in
[the deployment contract](pr-preview.md). Apply all its rollout gates first.
Close or expire by exact SHA, verify graph cleanup, then remove only the
recorded per-PR DNS/Access resources. Never run the controller from PR code.

Local tests: `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/preview` after package build.
