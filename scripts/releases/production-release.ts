import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { checkHostReadback } from "./host-readback.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { checkMotionHost, digest } from "../../apps/gateway/src/motion-metadata.ts";
import { dynamoPointerStore } from "../../apps/gateway/src/pointers/dynamo.ts";
import {
  advancePointer,
  initialPointer,
  readState,
  readPointer,
  PointerConflict,
  type PointerStore,
} from "../../apps/gateway/src/pointers/model.ts";
import {
  productionRegistry,
  productionTarget,
  signedRelease,
  productionKey,
} from "../../apps/gateway/src/production-release.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";
import {
  production,
  productionApp,
  imageRollout,
  productionWeights,
} from "../../registry/production-release.ts";
import { archiveClient } from "../lib/archive-client.ts";
import { archiveFiles } from "../lib/archive-files.ts";
import { artifactFiles, checkedHost, validateArchiveBuild } from "../lib/motion-artifact.ts";
import { assertPublicTree } from "../lib/public-tree.ts";

const { region, bucket, account, table, prefix } = production;
const client = archiveClient("Production", account, region, bucket);

const aws = {
  ...client,
  key: productionKey,
  store: (app: string): PointerStore =>
    dynamoPointerStore(region, table, { environment: "prod", app }),
};

async function graph(dir: string, app: string, key: typeof productionKey) {
  assertPublicTree(dir);
  const path = join(dir, "release.json");
  const bytes = await readFile(path);
  const release = await signedRelease(JSON.parse(bytes.toString()), app, key);
  validateArchiveBuild(release, bytes.length, "Production");
  const files = join(dir, "files");
  if (!isDeepStrictEqual(await artifactFiles(files), release.files))
    throw new Error("Production artifact differs from signed file inventory");
  const root = prefix + app + "/" + release.version + "/";
  async function archive(write: boolean, object: typeof client.object) {
    await archiveFiles(files, root + "files/", release.files, (k, p, h) => object(k, p, h, write));
    await object(root + "release.json", path, digest(bytes), write);
  }
  function versionFor(hostFingerprint: string | undefined) {
    const { version: _, ...body } = release;
    return digest(JSON.stringify({ ...body, hostFingerprint }));
  }
  return { release, archive, versionFor };
}

export async function productionRelease(args: string[], io = aws) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      app: { type: "string" },
      environment: { type: "string" },
      artifact: { type: "string" },
      previous: { type: "string" },
      candidate: { type: "string" },
      host: { type: "string" },
      registry: { type: "string" },
      "x-od-release": { type: "string" },
      "expect-generation": { type: "string" },
      approval: { type: "string" },
      actor: { type: "string" },
      reason: { type: "string" },
      "host-only": { type: "boolean" },
      phase: { type: "string" },
      weight: { type: "string", multiple: true },
      readback: { type: "string" },
      snapshot: { type: "string" },
      "dry-run": { type: "boolean" },
      "write-production": { type: "boolean" },
    },
  });
  function required(name: keyof typeof values) {
    const value = values[name];
    if (typeof value !== "string" || !value.trim() || value !== value.trim())
      throw new Error("Specify --" + name);
    return value;
  }
  const [action] = positionals;
  if (
    positionals.length !== 1 ||
    values.environment !== "prod" ||
    (action !== "archive" && action !== "status" && action !== "activate" && action !== "step")
  )
    throw new Error("Specify archive, status, step or activate and --environment prod");
  const app = productionApp(required("app"));
  const hostOnly = values["host-only"] === true;
  if (hostOnly && action !== "activate") throw new Error("--host-only requires activation");
  const productChange = action === "step" || (action === "activate" && !hostOnly);
  if (!productChange && values.weight) throw new Error("Unexpected production weight");
  const dry = values["dry-run"] === true;
  const write = values["write-production"] === true;
  const field = app === GAME_PRODUCT ? "gameHost" : "motionHost";
  const phase = values.phase;
  if (
    (hostOnly ? phase !== "prepare" && phase !== "finish" : phase !== undefined) ||
    (values.readback !== undefined && phase !== "finish") ||
    (values.snapshot !== undefined && !(dry && (hostOnly || productChange)))
  )
    throw new Error("Production host upgrade requires --phase prepare or finish");
  if (action === "status") {
    if (write || dry) throw new Error("Production status is read-only");
    await io.authorize(table + "-status");
    const pointer = await io.store(app).read();
    const image = pointer.rolloutId?.replace(/^prod-sha256-/, "sha256:");
    if (pointer.generation) productionTarget(pointer, image ?? "");
    return { ...pointer, "x-od-release": image };
  }
  if (write === dry) throw new Error("Specify either --dry-run or --write-production");
  const approval = dry && !values.approval ? "dry-run" : required("approval");
  if (action === "archive") {
    const artifact = await graph(required("artifact"), app, io.key);
    if (write) {
      await io.authorize("refly-prod-od-" + app + "-artifact-publisher");
      await artifact.archive(true, io.object);
    }
    return {
      app,
      approval,
      dry,
      version: artifact.release.version,
      source: artifact.release.source,
      hostFingerprint: artifact.release.hostFingerprint,
    };
  }
  const image = required("x-od-release");
  const generation = required("expect-generation");
  const expected = Number(generation);
  if (!/^(0|[1-9]\d*)$/.test(generation) || !Number.isSafeInteger(expected + 1))
    throw new Error("Invalid expected generation");
  const weight = hostOnly ? 100 : productionWeights.find((n) => String(n) === values.weight?.[0]);
  if (weight === undefined || (productChange && values.weight?.length !== 1))
    throw new Error("Specify one configured --weight");
  if (action === "activate" && !hostOnly && weight !== 0)
    throw new Error("Activate a new candidate at weight zero");
  if (action === "step" && !expected) throw new Error("A step requires an existing pointer");
  if (hostOnly && !expected)
    throw new Error("Host upgrade requires an existing production pointer");
  const registry = parseRegistry(await readFile(required("registry"), "utf8"));
  if (!productionRegistry(registry).includes(app)) throw new Error("Product delivery disabled");
  const host = await checkedHost(required("host"), "Production");
  const previous = await graph(required("previous"), app, io.key);
  const candidate = await graph(required("candidate"), app, io.key);
  for (const { release } of [previous, candidate]) {
    if (release.hostFingerprint !== host.fingerprint) throw new Error("Production host mismatch");
    checkMotionHost(release, host, registry.services?.product);
  }
  let state = readState({
    stable: previous.release.version,
    emergencyFallback: previous.release.version,
    candidate: candidate.release.version,
    rolloutId: imageRollout(image),
    weight,
    kill: false,
    rules: [],
    hostFingerprint: [host.fingerprint],
    approval,
  });
  const change = {
    actor: required("actor"),
    reason: required("reason"),
    at: new Date().toISOString(),
    source: "release" as const,
  };
  if (write) await io.authorize("refly-prod-od-" + app + "-pointer-publisher");
  const store = write ? io.store(app) : undefined;
  async function snapshot() {
    const { "x-od-release": _, ...pointer } = JSON.parse(
      await readFile(required("snapshot"), "utf8"),
    );
    return readPointer(pointer, { environment: "prod", app });
  }
  const current = store
    ? await store.read()
    : expected || values.snapshot
      ? await snapshot()
      : initialPointer({ environment: "prod", app });

  if (current.generation !== expected) throw new PointerConflict();
  if (expected) {
    const active = productionTarget(
      current,
      current.rolloutId?.replace(/^prod-sha256-/, "sha256:") ?? "",
    );
    if (phase === "finish") {
      const target = productionTarget(current, image);
      if (
        !current[field] ||
        target.fingerprint !== host.fingerprint ||
        target.stable !== state.stable ||
        target.candidate !== state.candidate
      )
        throw new Error("Expected an approved production host transition target");
      state.kill = current.kill;
    } else if (current[field]) {
      throw new Error("Finish the current host transition first");
    } else if (phase === "prepare") {
      if (current.kill) throw new Error("Cannot prepare a host transition while kill is active");
      if (
        current.rolloutId === state.rolloutId ||
        previous.versionFor(active.fingerprint) !== current.stable ||
        candidate.versionFor(active.fingerprint) !== current.candidate
      )
        throw new Error("Host upgrade requires a new image and both unchanged production graphs");
      state = {
        ...readState(current),
        approval,
        hostFingerprint: [...new Set([...current.hostFingerprint, host.fingerprint])],
        [field]: {
          fingerprint: host.fingerprint,
          rolloutId: imageRollout(image),
          stable: state.stable,
          candidate: candidate.release.version,
        },
      };
    } else {
      if (current.rolloutId !== state.rolloutId || active.fingerprint !== host.fingerprint)
        throw new Error("Image changes require a host transition");
      const samePair = state.stable === current.stable && state.candidate === current.candidate;
      if (action === "step" && !samePair)
        throw new Error("A step requires both unchanged production graphs");
      if (action === "activate" && samePair)
        throw new Error("Use step for the current production graphs");
      if (action === "step") state.kill = current.kill;
    }
  }
  advancePointer(current, expected, state, change);
  if (store) {
    await previous.archive(false, io.object);
    await candidate.archive(false, io.object);
  }
  if (phase === "finish")
    await checkHostReadback(
      required("readback"),
      "prod#" + app,
      expected,
      image,
      host.fingerprint,
      productionTarget(current, image).version,
    );
  if (store) await store.compareAndSwap(expected, state, change);
  return {
    app,
    dry,
    hostOnly,
    generation: expected + 1,
    "x-od-release": state.rolloutId?.replace(/^prod-sha256-/, "sha256:"),
    ...state,
    change,
  };
}

if (import.meta.main) console.log(JSON.stringify(await productionRelease(process.argv.slice(2))));
