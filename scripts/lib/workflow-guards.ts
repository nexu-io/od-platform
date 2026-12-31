const productionHost =
  "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && ((github.event.inputs.production_host == 'true' && !github.event.inputs.studio_source) || (github.event.inputs.production_host == 'false' && github.event.inputs.studio_source == github.sha)))) && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main'";
const studio =
  "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.studio_source && inputs.studio_source == github.sha)) && !inputs.production_host && !inputs.compose_motion && !inputs.ogsd_game_host && !inputs.test_remote_host && !inputs.register_fixed_test && !inputs.register_orbit && !inputs.bootstrap_fixed_test";
const ogsd =
  "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && github.event.inputs.ogsd_game_host == 'true' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main'";

const siteMerge =
  "github.repository == 'nexu-io/od-platform' && github.repository_id == '1482228800' && github.repository_owner_id == '263625318' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/site-merge-gateway.yml@refs/heads/main'";

const registration =
  "github.repository == 'nexu-io/od-platform' && github.repository_id == '1482228800' && github.repository_owner_id == '263625318' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/register-production-host.yml@refs/heads/main'";
const smokeGate =
  registration +
  " && vars.OD_ASSET_ARCHIVE_MODE == 'required' && needs.verify.outputs.digest != '' && needs.smoke.outputs.digest == needs.verify.outputs.digest";

export const workflowGuards = new Map([
  ["register-production-host.yml/verify", registration],
  ["register-production-host.yml/archive", smokeGate],
  [
    "register-production-host.yml/register",
    smokeGate + " && needs.archive.outputs.archived_digest == needs.verify.outputs.digest",
  ],
  ["site-merge-gateway.yml/build", siteMerge],
  ["site-merge-gateway.yml/publish", siteMerge],
  ["site-merge-gateway.yml/register", siteMerge + " && inputs.register_orbit"],
  [
    "archive-contract-index.yml/archive",
    "github.repository == 'nexu-io/od-platform' && github.event_name == 'push' && ((startsWith(github.ref, 'refs/tags/v') && github.workflow_ref == format('nexu-io/od-platform/.github/workflows/release.yml@{0}', github.ref)) || (startsWith(github.ref, 'refs/tags/dev-runtime-v') && github.workflow_ref == format('nexu-io/od-platform/.github/workflows/release-dev-runtime.yml@{0}', github.ref)))",
  ],
  [
    "archive-gateway-assets.yml/archive",
    "(github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main') || (" +
      registration +
      " && vars.OD_ASSET_ARCHIVE_MODE == 'required')",
  ],
  [
    "build-game-test.yml/build",
    "github.repository == 'nexu-io/od-platform' && github.repository_id == '1482228800' && github.repository_owner_id == '263625318' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/build-game-test.yml@refs/heads/main'",
  ],
  [
    "build-test-app.yml/verify",
    "github.repository == 'nexu-io/od-platform' && github.repository_id == '1482228800' && github.repository_owner_id == '263625318' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/build-test-app.yml@refs/heads/main'",
  ],
  [
    "ci.yml/verify-motion",
    "github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  ],
  [
    "contract-candidate.yml/candidate",
    "github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.conclusion == 'success'",
  ],
  [
    "gateway-release.yml/publish",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main'",
  ],
  [
    "gateway-release.yml/archive",
    "needs.publish.outputs.digest != '' && github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main'",
  ],
  [
    "gateway-release.yml/register",
    "${{ needs.publish.outputs.motion != 'none' && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main' && vars.ORBIT_OD_GRA_APP_ID != '' && github.event_name == 'workflow_dispatch' && inputs.register_orbit && !inputs.test_remote_host && vars.OD_ASSET_ARCHIVE_MODE == 'required' && needs.publish.outputs.digest != '' && needs.archive.outputs.archived_digest == needs.publish.outputs.digest }}",
  ],
  [
    "gateway-release.yml/register-fixed-test",
    "${{ needs.publish.outputs.motion != 'none' && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main' && vars.ORBIT_OD_PLATFORM_GATEWAY_APP_ID != '' && inputs.register_fixed_test && vars.OD_ASSET_ARCHIVE_MODE == 'required' && needs.publish.outputs.digest != '' && needs.archive.outputs.archived_digest == needs.publish.outputs.digest }}",
  ],
  [
    "pr-preview-build.yml/build",
    "github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  ],
  [
    "pr-preview-revoke.yml/revoke",
    "vars.OD_PR_PREVIEW_REVOCATION_ENABLED == 'true' && vars.OD_PR_PREVIEW_PILOT_RECEIPTS != '' && vars.OD_PR_PREVIEW_PILOT_RECEIPTS != '[]' && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  ],
  [
    "publish-design-test-artifacts.yml/publish",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-design-test.yml@refs/heads/main'",
  ],
  [
    "publish-design-test.yml/verify-build",
    "github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  ],
  [
    "publish-design-test.yml/publish",
    "inputs.publish && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  ],
  ["production-gateway.yml/build", productionHost],
  ["production-gateway.yml/publish", productionHost],
  [
    "publish-gateway-image.yml/production",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && inputs.production_host && !inputs.studio_source && !inputs.compose_motion && !inputs.ogsd_game_host && !inputs.test_remote_host && !inputs.register_fixed_test && !inputs.register_orbit && !inputs.bootstrap_fixed_test",
  ],
  ["publish-gateway-image.yml/review-studio", studio],
  ["publish-gateway-image.yml/production-studio", studio],
  [
    "publish-gateway-image.yml/register-studio",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && needs.production-studio.outputs.digest != '' && needs.production-studio.outputs.build_id != ''",
  ],
  ["ogsd-gateway.yml/build", ogsd],
  ["ogsd-gateway.yml/publish", ogsd],
  ["ogsd-gateway.yml/archive", "needs.publish.outputs.digest != '' && " + ogsd],
  [
    "publish-gateway-image.yml/ogsd",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && inputs.ogsd_game_host && inputs.compose_motion && !inputs.test_remote_host && !inputs.register_fixed_test && !inputs.register_orbit && !inputs.bootstrap_fixed_test && !inputs.production_host && !inputs.studio_source && vars.OD_ASSET_ARCHIVE_MODE == 'required'",
  ],
  [
    "publish-gateway-image.yml/release",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && !inputs.bootstrap_fixed_test && !inputs.ogsd_game_host && !inputs.production_host && !inputs.studio_source))",
  ],
  [
    "publish-gateway-image.yml/archive-bootstrap",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && inputs.bootstrap_fixed_test && !inputs.test_remote_host && !inputs.ogsd_game_host && !inputs.production_host && !inputs.studio_source && vars.OD_ASSET_ARCHIVE_MODE == 'required'",
  ],
  [
    "publish-gateway-image.yml/register-bootstrap",
    "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && vars.ORBIT_OD_PLATFORM_GATEWAY_APP_ID != '' && needs.archive-bootstrap.outputs.archived_digest == 'sha256:e5efb81189caad8a8f94a30bc0b8935e5db4de6c8eaf73ec4a9b0b270d33876c'",
  ],
  [
    "publish-staging-release.yml/publish",
    "github.repository == 'nexu-io/od-platform' && github.repository_id == '1482228800' && github.repository_owner_id == '263625318' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.publish && vars.OD_STAGING_PUBLISH_ENABLED == 'true'",
  ],
  ["release-dev-runtime.yml/archive-index", "github.repository == 'nexu-io/od-platform'"],
  ["release-dev-runtime.yml/publish", "github.repository == 'nexu-io/od-platform'"],
  ["release.yml/archive-index", "github.repository == 'nexu-io/od-platform'"],
  ["release.yml/publish", "github.repository == 'nexu-io/od-platform'"],
  [
    "revoke-preview-record.yml/revoke",
    "(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform' && github.workflow_ref == 'nexu-io/od-platform/.github/workflows/pr-preview-revoke.yml@refs/heads/main'",
  ],
]);
