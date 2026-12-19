import {
  decode,
  digest,
  fresh,
  httpsOrigin,
  identifier,
  integer,
  layer,
  record,
  rows,
  timestamp,
} from "./types.ts";
import catalog from "./catalog.json" with { type: "json" };
import design from "../lib/design-gateway.json" with { type: "json" };
import type { Environment, Layer, Readers } from "./types.ts";

export interface OrbitEvidence extends Layer {
  desired: string | null;
  observed: string | null;
  release: string | null;
  observedAt: string | null;
  desiredAt: string | null;
  generation: number | null;
  deployment: string | null;
  testVerified: boolean;
  fixedDesign: boolean;
  backend: string | null;
}

async function findRelease(
  readers: Readers,
  app: string,
  matches: (release: Record<string, unknown>) => boolean,
) {
  const seen = new Set<string>();
  for (let offset = 0; offset < 100_000; offset += 100) {
    const response = record(
      await readers.orbit([
        "releases",
        "list",
        app,
        "--query",
        "limit=100",
        "--query",
        `offset=${offset}`,
      ]),
    );
    const items = rows(response.items);
    const found = items.find((item) => item.app_id === app && identifier(item.id) && matches(item));
    if (found) return found;
    if (
      items.length < 100 ||
      items.some((item) => !identifier(item.id) || seen.has(String(item.id)))
    )
      return null;
    for (const item of items) seen.add(String(item.id));
  }
  return { failed: true };
}

function hasTestOnlyTag(uri: unknown) {
  if (typeof uri !== "string") return false;
  const reference = uri.split("@", 1)[0] ?? "";
  const image = reference.slice(reference.lastIndexOf("/") + 1);
  return image.split(":")[1]?.startsWith("test-only-") === true;
}

const designRef = "refs/heads/feat/design-gateway";

function fixedTarget(config: Environment) {
  return (
    config.orbitApp === design.appId &&
    config.orbitEnvironment === "test" &&
    config.url === "https://" + design.host &&
    (config.orbitTargetUrl ?? config.url) === config.url
  );
}

function matchesTarget(config: Environment, url: unknown) {
  const fixed = catalog.environments.test;
  return (
    httpsOrigin(url) === (config.orbitTargetUrl ?? config.url) ||
    (fixedTarget(config) &&
      config.namespace === fixed.namespace &&
      config.cluster === fixed.cluster &&
      config.gateway === fixed.gateway &&
      url === `http://${fixed.gateway}.${fixed.namespace}.svc.cluster.local`)
  );
}

function fixedDesignReceipt(
  config: Environment,
  app: string,
  release: Record<string, unknown> | null,
  artifact: Record<string, unknown>,
  expected: string | null,
) {
  const run =
    typeof release?.build_id === "string" &&
    /^nexu-io\/od-platform:([1-9][0-9]*)\.[1-9][0-9]*:test-only$/.exec(release.build_id);
  return Boolean(
    run &&
    app === config.orbitApp &&
    fixedTarget(config) &&
    release?.source_ref === designRef &&
    release.source_sha === design.source &&
    release.build_url === "https://github.com/nexu-io/od-platform/actions/runs/" + run[1] &&
    expected &&
    artifact.kind === "container" &&
    artifact.digest === expected &&
    artifact.uri === "ghcr.io/nexu-io/od-platform-gateway@" + expected &&
    artifact.tag === undefined &&
    artifact.scope === undefined,
  );
}

export async function servingDesignImage(readers: Readers, config: Environment, image: string) {
  if (!fixedTarget(config)) return false;
  const release = await findRelease(
    readers,
    config.orbitApp,
    (item) =>
      item.digest === image &&
      fixedDesignReceipt(config, config.orbitApp, item, decode(item.artifact_json), image),
  );
  return release?.digest === image;
}

export async function readOrbit(
  readers: Readers,
  config: Environment,
  app: string,
): Promise<OrbitEvidence> {
  const env = config.orbitEnvironment;
  const lane = env.startsWith("lane_");
  const [detail, desired] = await Promise.all([
    readers.orbit(["apps", "get", app]),
    readers.orbit(lane ? ["environments", "get", env] : ["apps", "desired-revisions", app, env]),
  ]);
  const data = record(detail);
  const target = rows(data.targets).find((item) => item.environment_id === env);
  const observation = rows(data.observations).find(
    (item) => item.environment_id === env && item.app_id === app,
  );
  const revisions = record(desired);
  const revision = lane
    ? rows(revisions.laneApps).find((item) => item.app_id === app)
    : rows(revisions.items).toSorted(
        (a, b) => (integer(b.generation) ?? -1) - (integer(a.generation) ?? -1),
      )[0];
  const deploymentId = identifier(revision?.deployment_id);
  const deployment = deploymentId
    ? record(record(await readers.orbit(["deployments", "get", deploymentId])).deployment)
    : {};
  const releaseId = lane ? revision?.release_id : deployment.release_id;
  const release = identifier(releaseId)
    ? await findRelease(readers, app, (item) => item.id === releaseId)
    : null;
  const binding = decode(target?.config_json);
  const laneEnvironment = record(revisions.environment);
  const laneExpires = timestamp(laneEnvironment.expires_at);
  const actual = digest(observation?.observed_digest);
  const expected = digest(release?.digest);
  const observedAt = timestamp(observation?.observed_at);
  const artifact = decode(release?.artifact_json);
  const result = {
    fixedDesign: fixedDesignReceipt(config, app, release, artifact, expected),
    desired: expected,
    observed: actual,
    release: identifier(release?.id),
    observedAt,
    desiredAt: timestamp(
      lane ? revision?.updated_at : (revision?.created_at ?? deployment.created_at),
    ),
    generation: integer(revision?.generation),
    deployment: deploymentId,
    testVerified: release?.test_verified === true || release?.test_verified === 1,
    backend: digest(record(record(artifact.images).api).digest),
  };
  let status: Layer;
  if (
    record(data.app).id !== app ||
    !Array.isArray(data.targets) ||
    !Array.isArray(data.observations) ||
    !(lane
      ? Array.isArray(revisions.laneApps) && laneEnvironment.id === env
      : Array.isArray(revisions.items)) ||
    binding.failed === true ||
    artifact.failed === true
  ) {
    status = layer("unavailable", "orbit read failed");
  } else if (!target || (!revision && !observation)) {
    status = layer(
      "unconfigured",
      !target ? "orbit target missing" : "no desired release or observation",
    );
  } else if (
    binding.namespace !== config.namespace ||
    binding.cluster !== config.cluster ||
    (app === config.orbitApp && !matchesTarget(config, binding.url))
  ) {
    status = layer("drift", "orbit target differs from catalog");
  } else if (lane && (!laneExpires || Date.parse(laneExpires) <= readers.now())) {
    status = layer("stale", "lane expired or expiry missing");
  } else if (
    !expected ||
    !actual ||
    !observedAt ||
    (!lane &&
      (result.generation === null ||
        !result.deployment ||
        deployment.id !== deploymentId ||
        deployment.app_id !== app ||
        deployment.environment_id !== env ||
        (revision?.release_id !== undefined && revision.release_id !== releaseId)))
  ) {
    status = layer("unavailable", "missing desired revision or observation");
  } else if (
    app === config.orbitApp &&
    !result.fixedDesign &&
    (release?.source_ref === designRef ||
      ((env !== "test" || app !== "app_c9df48f012a94294ae96abc09badf1c5") &&
        ((typeof release?.source_ref === "string" &&
          release.source_ref.startsWith("refs/heads/feat/site-merge-")) ||
          (typeof release?.build_id === "string" && release.build_id.endsWith(":test-only")) ||
          artifact.scope === "test-only" ||
          (typeof artifact.tag === "string" && artifact.tag.startsWith("test-only-")) ||
          hasTestOnlyTag(artifact.uri))))
  ) {
    status = layer("drift", "Test-only gateway outside its approved target");
  } else if (release?.available !== 1 && release?.available !== true) {
    status = layer("unavailable", "desired release unavailable");
  } else if (!fresh(observedAt, readers.now())) {
    status = layer("stale", "orbit observation expired");
  } else if (
    expected !== actual &&
    ["queued", "approved", "deploying", "running", "executing", "verifying"].includes(
      String(lane ? revision?.app_status : deployment.status),
    )
  ) {
    status = layer("rolling", "approved rollout has not converged");
  } else if (expected !== actual) {
    status = layer("drift", "orbit desired and observed digest differ");
  } else if (
    observation?.health !== "healthy" ||
    observation.release_id !== release?.id ||
    (lane
      ? laneEnvironment.status !== "ready" || revision?.app_status !== "ready"
      : deployment.status !== "succeeded")
  ) {
    status = layer("rolling", "orbit observation not healthy for desired release");
  } else {
    status = layer("matched", "orbit release observed");
  }
  return { ...status, ...result };
}
