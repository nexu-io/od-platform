import { designPointer, designSite } from "../../registry/design-delivery.ts";
import { designFrame, packDesign } from "./design-frame.ts";
import { checkHostReadback } from "./host-readback.ts";
import { overlay } from "../../registry/game-test-overlay.ts";
import { production } from "../../registry/production-release.ts";
import {
  cp,
  writeFile,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkMotionHost,
  digest,
  readMotionHost,
  readMotionRelease,
} from "../../apps/gateway/src/motion-metadata.ts";
import { readJson, releaseDirectory } from "../../apps/gateway/src/motion-store.ts";
import { FilePointerStore, readMotionFilePointer } from "../../apps/gateway/src/pointers/file.ts";
import { dynamoPointerStore } from "../../apps/gateway/src/pointers/dynamo.ts";
import {
  checkKey,
  PointerConflict,
  readState,
  selectedRelease,
  selectedAccountRelease,
  type PointerStore,
} from "../../apps/gateway/src/pointers/model.ts";
import { isWithinRoot } from "../../apps/gateway/src/shell.ts";
import {
  gameTestSite,
  laneGame,
  matchesSiteRegistry,
  matchesRehearsalRegistry,
} from "../../apps/gateway/src/ogsd.ts";
import { gamePointerApp, motionTestKey } from "../../apps/gateway/src/game-mount.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";
import {
  isReleaseVersion,
  MOTION_PRODUCT,
  SHARED_BUILD_FILE,
  TEST_MOTION_PARTITION,
} from "../../registry/motion-delivery.ts";
import { GAME_FIXTURE_LINK } from "../../registry/game-fixture.ts";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import session from "../../registry/game-session.json" with { type: "json" };
import {
  STAGING_ENV,
  STAGING_REGION,
  STAGING_POINTER_TABLE,
  STAGING_POINTER_PUBLISHER,
  stagingServicesAreIsolated,
  stagingMetadataMatches,
} from "../../registry/staging-release.ts";
import { archiveTestApp, checkArchiveReceipt, checkTestPointerPublisher } from "./test-archive.ts";
import { assertStagingRole } from "./staging-aws.ts";
import { artifactFiles, buildMotionArtifact } from "../lib/motion-artifact.ts";
import { verifyReleaseAttestation } from "../lib/release-attestation.ts";
import { assertPublicTree } from "../lib/public-tree.ts";
import { readReceiptWarnings, warnSymbols, type SymbolRelease } from "../lib/symbol-receipt.ts";

const {
  positionals: [action],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    store: { type: "string" },
    app: { type: "string" },
    fallback: { type: "string" },
    artifact: { type: "string" },
    build: { type: "string" },
    source: { type: "string" },
    builder: { type: "string" },
    registry: { type: "string" },
    "motion-test-partition": { type: "string" },
    "design-test-partition": { type: "string" },
    "game-test-partition": { type: "string" },
    host: { type: "string", multiple: true },
    "retained-host": { type: "string", multiple: true },
    "next-host": { type: "string" },
    "account-rollout": { type: "boolean" },
    readback: { type: "string" },
    image: { type: "string" },
    "image-receipt": { type: "string" },
    to: { type: "string" },
    expect: { type: "string" },
    actor: { type: "string" },
    reason: { type: "string" },
    environment: { type: "string" },
    "expect-generation": { type: "string" },
    approval: { type: "string" },
    pointer: { type: "string" },
    table: { type: "string" },
    region: { type: "string" },
    "symbol-receipts-dir": { type: "string" },
  },
});

const app = values.app ?? MOTION_PRODUCT;
const design = app === "design";
const designPartition = values["design-test-partition"];
const designTarget = designSite(designPartition);
if (
  designSite(app) ||
  (!design && designPartition !== undefined) ||
  (design &&
    (values["game-test-partition"] !== undefined ||
      (action !== "pack" && values.environment !== "test")))
)
  throw new Error("Invalid Design release scope");
const lane =
  design || (app === GAME_PRODUCT && values["game-test-partition"] === laneGame.partition);
const prepare = action === "prepare-hosts";
const finish = action === "finish-hosts";
const rotate = prepare || finish;
const motionPartition = values["motion-test-partition"];
const remoteMotion = motionPartition !== undefined;
const fixed = app === GAME_PRODUCT && values["game-test-partition"] === "game-mount-1214";
const mountedTest =
  lane ||
  fixed ||
  remoteMotion ||
  (app === GAME_PRODUCT && !!gameTestSite(values["game-test-partition"]));
const immutable = app !== MOTION_PRODUCT || remoteMotion;
if (
  app === TEST_MOTION_PARTITION ||
  (remoteMotion &&
    (app !== MOTION_PRODUCT ||
      motionPartition !== TEST_MOTION_PARTITION ||
      values.environment !== "test" ||
      values["game-test-partition"] !== undefined))
)
  throw new Error("Motion partition requires Test Motion");
if (
  values.environment === "prod" ||
  values.table?.trim() === production.table ||
  values.table?.trim().endsWith("/" + production.table)
)
  throw new Error("Use the dedicated production release CLI");

function required(name: keyof typeof values): string {
  const value = values[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Specify --${name}`);
  return value;
}

function target(name: "expect" | "to" | "fallback") {
  const value = required(name);
  if (value === "b4") return value;
  if (!isReleaseVersion(value)) throw new Error(`Invalid Motion release --${name}`);
  return value;
}

async function checkedRelease(artifact: string) {
  assertPublicTree(artifact);
  const metadata = await readJson(join(artifact, "release.json"));
  if (!stagingMetadataMatches(metadata, values.environment === STAGING_ENV))
    throw new Error("Release metadata does not match staging scope");
  const release = readMotionRelease(metadata, app);
  const files = await artifactFiles(join(artifact, "files"));
  if (
    Object.keys(files).length !== Object.keys(release.files).length ||
    Object.entries(files).some(([name, hash]) => release.files[name] !== hash)
  ) {
    throw new Error("Motion release files do not match metadata");
  }
  return release;
}

function verifyArtifact(
  directory: string,
  release: Awaited<ReturnType<typeof checkedRelease>>,
  builder?: string,
) {
  return verifyReleaseAttestation(
    directory,
    app,
    values.environment,
    release,
    builder,
    motionPartition,
  );
}

async function install(root: string, artifact: string) {
  if (app === MOTION_PRODUCT && (remoteMotion || values.registry)) await registryForRelease();
  const release = await checkedRelease(artifact);
  const builder = design || remoteMotion ? required("builder") : undefined;
  if (
    remoteMotion &&
    builder &&
    (!/^[a-f0-9]{40}$/.test(builder) || release.source !== required("source"))
  )
    throw new Error("Expected the Test Motion builder and product source");
  const parent = join(root, "releases");
  await mkdir(parent, { recursive: true });
  const staged = await mkdtemp(join(parent, ".install-"));
  try {
    await mkdir(join(staged, "files"));
    for (const file of Object.keys(release.files)) {
      const destination = join(staged, "files", file);
      await mkdir(join(destination, ".."), { recursive: true });
      await copyFile(join(artifact, "files", file), destination);
    }
    await copyFile(join(artifact, "release.json"), join(staged, "release.json"));
    if (design) {
      const { directory, revision } = await designFrame(artifact, join(staged, "files"));
      await cp(directory, join(staged, "frames", revision), { recursive: true });
      await designFrame(staged, join(staged, "files"));
      await writeFile(join(staged, "builder"), required("builder"));
    }
    const stagedRelease = await checkedRelease(staged);
    if (stagedRelease.version !== release.version) throw new Error("Staged release changed");
    await verifyArtifact(staged, stagedRelease, builder);
    const installed = releaseDirectory(root, release.version);
    try {
      await rename(staged, installed);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
      const existing = await checkedRelease(installed);
      if (existing.version !== release.version) throw error;
      if (design) {
        if ((await readFile(join(installed, "builder"), "utf8")) !== builder)
          throw new Error("Unexpected Design builder", { cause: error });
        await designFrame(installed, join(installed, "files"));
      }
      await verifyArtifact(installed, existing, builder);
    }
    return release.version;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

async function readHostCohort(dirs: string[], approved?: string[]) {
  const descriptors = await Promise.all(dirs.map(readHostDirectory));
  if (mountedTest) {
    const hashes = new Map<string, string>();
    for (const { host, sha } of descriptors) {
      const previous = hashes.get(host.fingerprint);
      if (previous && previous !== sha)
        throw new Error("Mounted Test shells disagree on descriptor SHA for one host fingerprint");
      hashes.set(host.fingerprint, sha);
    }
    if (hashes.size > 1 && approved?.length !== 2)
      throw new Error(
        "Mounted Test serving shells must share a host fingerprint and descriptor SHA",
      );
    if (
      approved &&
      (approved.length > 2 || [...hashes.keys()].some((fp) => !approved.includes(fp)))
    )
      throw new Error("Mounted Test host fingerprint is not approved by the pointer");
  }
  if (finish) {
    const receipt = (await readFile(required("image-receipt"), "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "");
    const serving = descriptors[0]!;
    const kind = design
      ? "Design"
      : lane
        ? "OGSD"
        : fixed && receipt.length === 5
          ? "Design"
          : "Test";
    if (
      receipt.length !== (kind === "Test" ? 4 : 5) ||
      receipt[0] !== kind + " gateway " + required("image") ||
      !/^Platform [0-9a-f]{40}$/.test(receipt[1]!) ||
      (kind !== "Test" && !/^Motion [0-9a-f]{40}$/.test(receipt[2]!)) ||
      receipt.at(-2) !== "Host SHA-256 " + serving.sha ||
      receipt.at(-1) !== "Host fingerprint " + serving.host.fingerprint
    )
      throw new Error("Test image receipt does not match the requested digest and serving shells");
  }
  const live = descriptors.map(({ host }) => host);
  const next = prepare ? await readHostDirectory(required("next-host")) : undefined;
  const retained = await Promise.all((values["retained-host"] ?? []).map(readHostDirectory));
  const assets = new Map<string, string>();
  for (const host of [...live, ...retained.map((entry) => entry.host)]) {
    for (const [url, hash] of Object.entries(host.files)) {
      const existing = assets.get(url);
      if (existing && existing !== hash)
        throw new Error(`Shared asset fingerprint collision: ${url}`);
      assets.set(url, hash);
    }
  }
  for (const dir of dirs) {
    const root = await realpath(dir);
    for (const [url, hash] of assets) {
      const actual = await readHostAsset(root, url);
      if (actual === undefined)
        throw new Error(`Motion host ${dir} is missing shared asset: ${url}`);
      if (digest(actual) !== hash)
        throw new Error(`Motion host ${dir} asset differs from fingerprint: ${url}`);
    }
  }
  if (next) {
    const dir = await realpath(required("next-host"));
    for (const [url, hash] of Object.entries(next.host.files)) {
      const bytes = await readHostAsset(dir, url);
      if (!bytes || digest(bytes) !== hash || (assets.has(url) && assets.get(url) !== hash))
        throw new Error("Invalid or conflicting next host asset: " + url);
    }
    live.push(next.host);
  }
  return live;
}

async function readHostDirectory(dir: string) {
  assertPublicTree(dir);
  const bytes = await readFile(join(dir, SHARED_BUILD_FILE));
  return { host: readMotionHost(JSON.parse(bytes.toString("utf8"))), sha: digest(bytes) };
}

async function readHostAsset(dir: string, url: string) {
  try {
    const file = await realpath(join(dir, url));
    if (!isWithinRoot(dir, file))
      throw new Error(`Motion host asset is outside its shell directory: ${url}`);
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function registryForRelease() {
  const registry = parseRegistry(await readFile(required("registry"), "utf8"));
  const partition = values["game-test-partition"];
  if (app === MOTION_PRODUCT && registry.motionTestPartition !== motionPartition)
    throw new Error("Motion pointer does not match the registry partition");
  if (design && (!designTarget || registry.designTestPartition !== designPartition))
    throw new Error("Design pointer does not match the registry partition");
  const site =
    gameTestSite(partition) ??
    gameTestSite(registry.gameTestPartition) ??
    (registry.products.some((p) => p.serviceUrl === laneGame.service) ? laneGame : undefined) ??
    (registry.products.some((p) => p.serviceUrl === overlay.motion) ? overlay : undefined);
  if (remoteMotion && !site) throw new Error("Test Motion requires the shared Test site registry");
  if (design && (designTarget?.site === "shared-test") !== (site === overlay))
    throw new Error("Design partition does not match site");
  if (site) {
    const paired =
      registry.designTestPartition &&
      designSite(registry.designTestPartition)?.site === "shared-test" &&
      site === overlay
        ? {
            ...registry,
            products: registry.products.filter((p) => p.name !== "design"),
            appDelivery: registry.appDelivery?.filter((name) => name !== "design") ?? [],
          }
        : registry;
    const rehearsal = site === overlay && matchesRehearsalRegistry(paired);
    const validTarget = remoteMotion
      ? rehearsal
      : design
        ? site === overlay
        : app === GAME_PRODUCT && partition === site.partition;
    if (
      !validTarget ||
      values.environment !== "test" ||
      (!rehearsal && !matchesSiteRegistry(paired, site))
    )
      throw new Error("OGSD or shared Game release requires the exact Test registry and partition");
    if (values.table !== undefined || values.region !== undefined) {
      if (remoteMotion)
        motionTestKey(motionPartition, values.environment, values.table, values.region);
      else gamePointerApp(app, partition, values.environment, values.table, values.region);
    }
  }
  if (
    values.environment === STAGING_ENV &&
    (!stagingServicesAreIsolated(registry) ||
      registry.motionDelivery ||
      registry.links?.[GAME_FIXTURE_LINK])
  )
    throw new Error("Staging pointer requires isolated staging registry without fixture");

  if (
    app === MOTION_PRODUCT
      ? registry.motionDelivery !== "import-map"
      : !registry.appDelivery?.includes(app)
  ) {
    throw new Error("Registry has not enabled App import maps");
  }
  return registry;
}

async function validatedRelease(
  root: string,
  version: string,
  hosts: Awaited<ReturnType<typeof readHostCohort>>,
  service: string | undefined,
  builder?: string,
) {
  const directory = releaseDirectory(root, version);
  const release = await checkedRelease(directory);
  if (release.version !== version)
    throw new Error("Motion release directory does not match version");
  if (design) {
    const pinned = await readFile(join(directory, "builder"), "utf8");
    if (builder !== undefined && builder !== pinned) throw new Error("Unexpected Design builder");
    builder = pinned;
    await designFrame(directory, join(directory, "files"));
  }
  await verifyArtifact(directory, release, builder);
  for (const host of hosts) {
    if (values.environment === STAGING_ENV && release.hostFingerprint !== host.fingerprint)
      throw new Error("Staging release host fingerprint mismatch");
    checkMotionHost(release, host, service);
  }
  return release;
}

async function archive() {
  const root = resolve(required("store"));
  const version = target("to");
  const builder = required("builder");
  if (
    values.environment !== "test" ||
    !immutable ||
    version === "b4" ||
    !/^[a-f0-9]{40}$/.test(builder) ||
    !values.host?.length
  )
    throw new Error("Archive requires a Test App version, platform builder SHA and host");
  const registry = await registryForRelease();
  const hosts = await readHostCohort(values.host);
  const release = await validatedRelease(root, version, hosts, registry.services?.product, builder);
  if (release.source !== required("source")) throw new Error("Unexpected product source");
  await archiveTestApp(root, release);
  return version;
}

async function validateTargets(
  root: string,
  versions: string[],
  service: string | undefined,
  { symbolWarnings, approved }: { symbolWarnings?: string[]; approved?: string[] } = {},
) {
  if (!values.host?.length) throw new Error("Specify --host for every serving shell build");
  const hosts = await readHostCohort(values.host, approved);
  for (const version of new Set(versions)) {
    if (version === "b4") {
      if (immutable) throw new Error("Archived releases require an immutable fallback");
      continue;
    }
    const release = await validatedRelease(root, version, hosts, service);
    if (
      values.table &&
      immutable &&
      values.environment === "test" &&
      (action === "activate" || action === "set-pointer" || rotate)
    )
      await checkArchiveReceipt(root, release);
    if (symbolWarnings && app === MOTION_PRODUCT) {
      const expected: SymbolRelease = {
        product: MOTION_PRODUCT,
        digest: version,
        source: release.source,
        files: release.files,
        publicDir: join(releaseDirectory(root, version), "files"),
      };
      const dir = values["symbol-receipts-dir"];
      const warnings = readReceiptWarnings(dir && join(dir, version + ".json"), expected);
      symbolWarnings.push(...warnSymbols(expected, warnings));
    }
  }
  const fingerprints = [...new Set(hosts.map(({ fingerprint }) => fingerprint))];
  return prepare ? fingerprints : fingerprints.toSorted();
}

function pointerStore(): PointerStore {
  if (app !== GAME_PRODUCT && values["game-test-partition"] !== undefined)
    throw new Error("Game partition requires Game");
  const environment = required("environment");
  const key = {
    environment,
    app: design
      ? designPointer(designPartition, environment, values.table, values.region)
      : remoteMotion
        ? motionTestKey(motionPartition, environment, values.table, values.region)
        : gamePointerApp(
            app,
            values["game-test-partition"],
            environment,
            values.table,
            values.region,
          ),
  };
  if (key.environment === STAGING_ENV) {
    if (
      app !== GAME_PRODUCT ||
      values.table !== STAGING_POINTER_TABLE ||
      values.region !== STAGING_REGION
    )
      throw new Error(
        "Staging pointer management requires the exact staging Game table and region",
      );
    assertStagingRole(STAGING_POINTER_PUBLISHER);
  } else if (values.table === STAGING_POINTER_TABLE) {
    throw new Error("Staging pointer table cannot be used by another environment");
  }
  if (app !== MOTION_PRODUCT && !["local", "test", STAGING_ENV].includes(key.environment))
    throw new Error("Non-Motion pointer management is Test only");
  if (values.table !== undefined)
    return dynamoPointerStore(required("region"), required("table"), key);
  return new FilePointerStore(resolve(required("store")), key);
}

function readStatus() {
  return app === MOTION_PRODUCT && values.environment === undefined && values.table === undefined
    ? readMotionFilePointer(resolve(required("store")), MOTION_PRODUCT)
    : pointerStore().read();
}

function expectedGeneration() {
  const value = required("expect-generation");
  const generation = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(generation))
    throw new Error("Invalid --expect-generation");
  return generation;
}

async function pointerRegistry() {
  const registry = await registryForRelease();
  if (app === GAME_PRODUCT && registry.gameTestPartition !== values["game-test-partition"])
    throw new Error("Game pointer does not match the registry partition");
  if (
    fixed &&
    (rotate || action === "check-hosts") &&
    (registry.motionDelivery ||
      registry.motionTestPartition ||
      registry.sharedSessionCookies?.motion !== "om_session" ||
      !registry.products.some(
        (p) => p.name === MOTION_PRODUCT && p.serviceUrl === session.motionService,
      ))
  )
    throw new Error("Fixed Test Game rotation requires the bundled Motion registry");
  return registry;
}

async function commitPointer(root: string, store: PointerStore, setState: boolean) {
  const registry = await pointerRegistry();
  if (values.table && values.environment !== STAGING_ENV && immutable)
    await checkTestPointerPublisher(
      app,
      required("environment"),
      values.table,
      required("region"),
      designPartition,
    );
  const expected = expectedGeneration();
  const current = await store.read();
  if (current.generation !== expected) throw new PointerConflict();
  if (
    rotate &&
    (!expected ||
      values.to !== undefined ||
      values.fallback !== undefined ||
      values.pointer !== undefined)
  )
    throw new Error(
      "Mounted Test host transition requires two serving shells and an existing pointer",
    );
  if (
    (design || rotate) &&
    (values.host?.length !== 2 ||
      new Set(await Promise.all(values.host.map((dir) => realpath(dir)))).size !== 2)
  )
    throw new Error("Host transition requires two serving shells");
  const state = rotate
    ? readState(current)
    : setState
      ? readState(await readJson(required("pointer")))
      : {
          ...readState(current, true),
          stable: target("to"),
          candidate: null,
          emergencyFallback: !immutable
            ? "b4"
            : values.fallback === undefined
              ? current.emergencyFallback
              : target("fallback"),
          rolloutId: null,
          weight: 0,
          kill: false,
          rules: [],
        };
  const selected = values["account-rollout"]
    ? selectedAccountRelease(current)
    : selectedRelease(current);
  if (!setState && selected !== target("expect")) throw new PointerConflict();
  if (immutable && [state.stable, state.emergencyFallback, state.candidate].includes("b4"))
    throw new Error(
      remoteMotion
        ? "Test Motion requires an immutable fallback"
        : "Non-Motion releases require an immutable fallback",
    );
  if (design && state.stable === state.emergencyFallback)
    throw new Error("Design requires a distinct immutable fallback");
  const targets = [
    state.stable,
    state.emergencyFallback,
    ...(state.candidate ? [state.candidate] : []),
  ];
  const symbolWarnings: string[] = [];
  const hosts = targets.every((version) => version === "b4")
    ? []
    : await validateTargets(root, targets, registry.services?.product, { symbolWarnings });
  if (mountedTest && expected) {
    const approved = current.hostFingerprint;
    const live = hosts[0]!;
    if (
      !approved.includes(live) ||
      approved.length !== (finish ? 2 : 1) ||
      hosts.length !== (prepare ? 2 : 1)
    )
      throw new Error(
        "Invalid mounted Test host transition. Prepare before rolling and finish after readback",
      );
    if (finish)
      await checkHostReadback(
        required("readback"),
        "test#" + current.app,
        expected,
        required("image"),
        live,
        selected,
      );
  }
  await store.compareAndSwap(
    expected,
    { ...state, hostFingerprint: hosts, approval: required("approval") },
    {
      actor: required("actor"),
      reason: required("reason"),
      at: new Date().toISOString(),
      source: "release",
      ...(symbolWarnings.length && { symbolWarnings }),
    },
  );
}

try {
  checkKey({ environment: "local", app });
  if (
    (rotate && !mountedTest) ||
    (values["account-rollout"] && (!rotate || lane || fixed)) ||
    (!prepare && values["next-host"] !== undefined) ||
    (!finish &&
      (values.readback !== undefined ||
        values.image !== undefined ||
        values["image-receipt"] !== undefined))
  )
    throw new Error("Invalid mounted Test host transition arguments");
  switch (action) {
    case "pack":
      console.log(
        design && values.environment === "test"
          ? await packDesign(required("build"), required("artifact"), required("source"))
          : await buildMotionArtifact(
              required("build"),
              required("artifact"),
              required("source"),
              app,
              values.environment,
            ),
      );
      break;
    case "install":
      console.log(await install(resolve(required("store")), resolve(required("artifact"))));
      break;
    case "archive":
      console.log(await archive());
      break;
    case "prepare-hosts":
    case "finish-hosts":
    case "activate":
    case "set-pointer":
      await commitPointer(resolve(required("store")), pointerStore(), action === "set-pointer");
      break;
    case "migrate":
    case "rollback-migration": {
      if (app !== MOTION_PRODUCT) throw new Error("Only Motion supports legacy pointer migration");
      const store = pointerStore();
      if (!(store instanceof FilePointerStore)) throw new Error("Migration requires a file store");
      await store.migrate(expectedGeneration(), action === "rollback-migration");
      break;
    }
    case "check-hosts": {
      const root = resolve(required("store"));
      const registry = await pointerRegistry();
      const state = await readStatus();
      await validateTargets(
        root,
        [state.stable, state.emergencyFallback, ...(state.candidate ? [state.candidate] : [])],
        registry.services?.product,
        { approved: state.hostFingerprint },
      );
      break;
    }
    case "status":
      if (
        design ||
        (app === MOTION_PRODUCT && (remoteMotion || values.registry)) ||
        (app === GAME_PRODUCT && (values.registry || mountedTest))
      )
        await pointerRegistry();
      console.log(JSON.stringify(await readStatus(), null, 2));
      break;
    default:
      throw new Error(
        "Specify pack, install, archive, activate, set-pointer, prepare-hosts, finish-hosts, migrate, rollback-migration, check-hosts, or status",
      );
  }
} catch (error) {
  console.error(`motion-release: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
