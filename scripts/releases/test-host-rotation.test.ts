import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGateway } from "../../apps/gateway/src/app.ts";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import { laneGame } from "../../apps/gateway/src/ogsd.ts";
import { TEST_MOTION_PARTITION } from "../../registry/motion-delivery.ts";
import { overlay } from "../../registry/game-test-overlay.ts";
import {
  artifact as writeArtifact,
  body,
  documentHost,
  host,
  writeJson,
} from "../lib/motion-release-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import {
  sharedRegistry,
  source,
  fakeArchive,
  pointerFixture,
  replaceOption,
} from "../lib/test-pointer-fixture.ts";
import { ogsdOrigin, ogsdBase } from "../../registry/ogsd-game.ts";
import { fixedGame, mountedReader } from "../../apps/gateway/src/game-mount.ts";
import { laneOptions } from "../lib/ogsd-fixture.ts";
import { initialPointer, readState } from "../../apps/gateway/src/pointers/model.ts";
import session from "../../registry/game-session.json" with { type: "json" };

const fixedRegistry = {
  ...sharedRegistry,
  products: [
    { name: "motion", serviceUrl: session.motionService },
    { name: "game", serviceUrl: fixedGame },
  ],
  sharedSessionCookies: { motion: "om_session" },
  gameTestPartition: "game-mount-1214",
  motionDelivery: undefined,
  motionTestPartition: undefined,
};
const fixed = fixedRegistry.gameTestPartition;

async function hostRotation(root: string, partition = laneGame.partition) {
  const laneHost = partition === laneGame.partition;
  const app = partition === TEST_MOTION_PARTITION ? "motion" : "game";
  const store = join(root, app);
  const registryFile = join(root, "registry.json");
  const cli = (args: string[]) => [
    "scripts/releases/motion-release.ts",
    ...args,
    "--app",
    app,
    "--store",
    store,
    "--registry",
    registryFile,
    "--host",
    join(root, "shell"),
  ];
  fakeArchive(root);
  const old = await documentHost(join(root, "shell"));
  const { version } = await writeArtifact(join(store, "releases"), {
    ...body,
    manifest: { ...body.manifest, name: app },
  });
  const registry = laneHost
    ? laneOptions.registry
    : partition === fixed
      ? fixedRegistry
      : sharedRegistry;
  await writeJson(registryFile, registry);
  await documentHost(join(root, "second"));
  const descriptor = readFileSync(join(store, "releases", version, "release.json"));
  writeFileSync(join(store, "test-" + version + ".sha256"), digest(descriptor));
  const fixture = await pointerFixture(root, app);
  const { transactions } = fixture;
  const lane = [
    "--environment",
    "test",
    "--" + app + "-test-partition",
    partition,
    "--host",
    join(root, "second"),
    "--table",
    "refly-test-od-release-pointers",
    "--region",
    "us-east-1",
  ];
  const args = cli([
    "activate",
    ...lane,
    "--expect-generation",
    "0",
    "--expect",
    "b4",
    "--to",
    version,
    "--fallback",
    version,
    "--actor",
    "operator",
    "--approval",
    "test",
    "--reason",
    "rotate",
  ]);
  const current = () =>
    JSON.parse(JSON.parse(transactions.at(-1)!).TransactItems[0].Put.Item.payload.S);
  const next = join(root, "next");
  const original = join(root, "original");
  await documentHost(original);
  const fresh = await documentHost(next, "19.2.10");
  const file = join(root, "pods.json");
  const receipt = join(root, "image.txt");
  const image = "sha256:" + digest("image");
  const evidence = ["--readback", file, "--image", image, "--image-receipt", receipt];
  const proof = async (fingerprint: string, generation: number, selected: string, other = {}) => {
    const kind = laneHost ? "OGSD" : partition === fixed ? "Design" : "Test";
    const hostSha = digest(readFileSync(join(root, "shell", ".od-motion-host.json")));
    writeFileSync(
      receipt,
      [
        kind + " gateway " + image,
        "Platform " + source,
        ...(kind === "Test" ? [] : ["Motion " + source]),
        "Host SHA-256 " + hostSha,
        "Host fingerprint " + fingerprint,
      ].join("\n\n"),
    );
    const pod = { ready: true, fingerprint, image, generation, version: selected };
    await writeJson(file, {
      partition: "test#" + partition,
      observedAt: new Date().toISOString(),
      drained: true,
      pods: [
        { ...pod, uid: randomUUID() },
        { ...pod, uid: randomUUID(), ...other },
      ],
    });
  };
  return {
    ...fixture,
    args,
    lane,
    cli,
    version,
    old,
    fresh,
    current,
    next,
    original,
    evidence,
    proof,
    receipt,
    image,
    store,
  };
}

it("rotates OGSD hosts in both directions with two audited CAS writes each", async () => {
  using temp = tempDirectory("ogsd-rotate-");
  const root = temp.path;
  await using fixture = await hostRotation(root);
  const {
    run,
    transactions,
    args,
    lane,
    cli,
    version,
    old,
    fresh,
    current,
    next,
    original,
    evidence,
    proof,
  } = fixture;
  await run(args);
  const probe = async (shellDir: string) => {
    const reader = mountedReader("game", laneGame.partition, async () => current());
    const gateway = createGateway({
      ...laneOptions,
      shellDir,
      appStore: root,
      appPointers: new Map([["game", reader]]),
    });
    const page = await gateway.request(ogsdOrigin + ogsdBase, { headers: { accept: "text/html" } });
    return page.status;
  };
  const responses = () => Promise.all([probe(original), probe(next)]);
  expect(await responses()).toEqual([200, 503]);
  const update = replaceOption(
    replaceOption(args, "--expect", version),
    "--expect-generation",
    "1",
  );
  const rotate = replaceOption(replaceOption(update, "--to"), "--fallback");
  const begin = [...rotate.with(1, "prepare-hosts"), "--next-host", next];
  await run(begin);
  expect(await responses()).toEqual([200, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [old, fresh], generation: 2 });
  await expect(run(begin)).rejects.toMatchObject({ stderr: expect.stringContaining("changed") });
  await expect(run(replaceOption(update, "--expect-generation", "2"))).rejects.toMatchObject({
    stderr: expect.stringContaining("host transition"),
  });
  const finish = [
    ...replaceOption(rotate.with(1, "finish-hosts"), "--expect-generation", "2"),
    ...evidence,
  ];
  const shells = async (v: string) => {
    for (const dir of ["shell", "second"]) await host(join(root, dir), v);
  };
  await shells("19.2.10");
  await proof(fresh, 2, version, { version: old });
  await expect(run(finish)).rejects.toMatchObject({ stderr: expect.stringContaining("readback") });
  await proof(fresh, 2, version);
  await run(finish);
  expect(await responses()).toEqual([503, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [fresh], generation: 3 });
  await run(
    replaceOption(replaceOption(begin, "--expect-generation", "3"), "--next-host", original),
  );
  expect(await responses()).toEqual([200, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [fresh, old], generation: 4 });
  await shells("19.2.9");
  await proof(old, 4, version);
  await run(replaceOption(finish, "--expect-generation", "4"));
  expect(current()).toMatchObject({ hostFingerprint: [old], generation: 5, stable: version });
  expect(await responses()).toEqual([200, 503]);
  expect(transactions).toHaveLength(5);
  expect(JSON.parse((await run(cli(["status", ...lane]))).stdout).audit).toHaveLength(5);
}, 30_000);

it.each([
  { partition: laneGame.partition, full: false },
  { partition: overlay.partition, full: false },
  { partition: fixed, full: false },
  { partition: TEST_MOTION_PARTITION, full: false },
  { partition: TEST_MOTION_PARTITION, full: true },
])(
  "aborts $partition preparation without changing the rollout (full account rollout $full)",
  async ({ partition, full }) => {
    using temp = tempDirectory("ogsd-abort-");
    await using fixture = await hostRotation(temp.path, partition);
    const { args, store, current, run, version, next, old, proof, evidence, receipt, image } =
      fixture;
    const releases = join(store, "releases");
    const extra = async (label: string) => {
      const graph = await writeArtifact(releases, {
        ...body,
        source: label.repeat(40),
        manifest: {
          ...body.manifest,
          name: partition === TEST_MOTION_PARTITION ? "motion" : "game",
        },
      });
      writeFileSync(
        join(store, "test-" + graph.version + ".sha256"),
        digest(readFileSync(join(graph.artifactDir, "release.json"))),
      );
      return graph.version;
    };
    const selection = {
      ...readState(initialPointer({ environment: "test", app: partition })),
      stable: version,
      candidate: await extra("b"),
      emergencyFallback: await extra("c"),
      kill: !full,
      weight: full ? 100 : 37,
      rolloutId: "rollout",
      rules: full ? [] : [{ kind: "internal" }, { kind: "country", countries: ["US"] }],
      approval: "test",
      hostFingerprint: [old],
    };
    const file = join(temp.path, "state.json");
    await writeJson(file, selection);
    const base = replaceOption(replaceOption(args, "--to"), "--fallback");
    const set = [...replaceOption(base.with(1, "set-pointer"), "--expect"), "--pointer", file];
    await run(set);
    const selected = full ? selection.candidate : selection.emergencyFallback;
    const start = replaceOption(base, "--expect", selected);
    if (full) start.push("--account-rollout");
    await run([
      ...replaceOption(start.with(1, "prepare-hosts"), "--expect-generation", "1"),
      "--next-host",
      next,
    ]);
    expect(current()).toMatchObject({
      ...selection,
      hostFingerprint: [old, expect.any(String)],
      generation: 2,
    });
    await expect(run(replaceOption(set, "--expect-generation", "2"))).rejects.toMatchObject({
      stderr: expect.stringContaining("host transition"),
    });
    const finish = [
      ...replaceOption(start.with(1, "finish-hosts"), "--expect-generation", "2"),
      ...evidence,
    ];
    await proof(old, 2, selected);
    const valid = readFileSync(receipt, "utf8");
    for (const bad of [
      valid.replace(image, "sha256:" + digest("wrong")),
      valid.replace(old, digest("mismatch")),
      valid.replace(/SHA-256 .+/, "SHA-256 " + digest("unrelated")),
    ]) {
      writeFileSync(receipt, bad);
      await expect(run(finish)).rejects.toMatchObject({
        stderr: expect.stringContaining("receipt"),
      });
    }
    writeFileSync(receipt, valid.replaceAll("\n\n", "\r\n  \t\r\n"));
    await run(finish);
    expect(current()).toMatchObject({ ...selection, generation: 3 });
  },
  30_000,
);

function rotationCommands(fixture: Awaited<ReturnType<typeof hostRotation>>) {
  const { args, version, next, evidence, run, cli, lane } = fixture;
  const check = cli(["check-hosts", ...lane]);
  const base = replaceOption(
    replaceOption(replaceOption(args, "--to"), "--fallback"),
    "--expect",
    version,
  );
  const change = (action: string, generation: number) =>
    replaceOption(base.with(1, action), "--expect-generation", String(generation));
  return {
    prepare: (generation = 1, target = next) =>
      run([...change("prepare-hosts", generation), "--next-host", target]),
    finish: (generation: number) => run([...change("finish-hosts", generation), ...evidence]),
    check: () => run(check),
    preflight: () => run(replaceOption(check, "--host", next)),
    status: async () => JSON.parse((await run(cli(["status", ...lane]))).stdout),
  };
}

it.each([overlay.partition, TEST_MOTION_PARTITION, fixed])(
  "checks only the prepared %s pair and restores it before a late rollback",
  async (partition) => {
    using temp = tempDirectory("shared-rotate-");
    const root = temp.path;
    await using fixture = await hostRotation(root, partition);
    const { run, args, version, old, original, proof, fresh, transactions } = fixture;
    const { prepare, finish, check, status } = rotationCommands(fixture);
    const first = join(root, "shell");
    const second = join(root, "second");
    await run(args);
    await host(second, "19.2.10");
    const mixed = { stderr: expect.stringContaining("descriptor SHA") };
    await expect(check()).rejects.toMatchObject(mixed);
    await expect(prepare()).rejects.toMatchObject(mixed);
    await host(first, "19.2.10");
    await expect(check()).rejects.toMatchObject({
      stderr: expect.stringContaining("not approved"),
    });
    const activate = replaceOption(
      replaceOption(args, "--expect-generation", "1"),
      "--expect",
      version,
    );
    await expect(run(activate)).rejects.toMatchObject({
      stderr: expect.stringContaining("host transition"),
    });
    await documentHost(first);
    await documentHost(second);
    await prepare();
    expect(await status()).toMatchObject({
      app: partition,
      generation: 2,
      hostFingerprint: [old, fresh],
    });
    await check();
    await host(second, "19.2.11");
    await expect(check()).rejects.toMatchObject({
      stderr: expect.stringContaining("not approved"),
    });
    await host(second, "19.2.10");
    await check();
    await expect(finish(2)).rejects.toMatchObject(mixed);
    await host(first, "19.2.10");
    await proof(fresh, 2, version, { generation: 1 });
    await expect(finish(2)).rejects.toMatchObject({ stderr: expect.stringContaining("readback") });
    await proof(fresh, 2, version);
    await finish(2);
    expect(await status()).toMatchObject({ generation: 3, hostFingerprint: [fresh] });
    await prepare(3, original);
    expect(await status()).toMatchObject({ generation: 4, hostFingerprint: [fresh, old] });
    await documentHost(first);
    await documentHost(second);
    await proof(old, 4, version);
    await finish(4);
    expect(await status()).toMatchObject({
      generation: 5,
      hostFingerprint: [old],
      stable: version,
    });
    expect(transactions).toHaveLength(5);
  },
  30_000,
);

it("commits one audited Game prepare when two writers race on the same generation", async () => {
  using temp = tempDirectory("rotate-race-");
  await using fixture = await hostRotation(temp.path, overlay.partition);
  const { run, args, old, fresh, operations, transactions } = fixture;
  const { prepare, status } = rotationCommands(fixture);
  const other = join(temp.path, "other");
  const alternative = await documentHost(other, "19.2.11");
  await run(args);
  const before = await status();
  operations.length = 0;
  fixture.raceNextTwoWrites();
  const results = await Promise.allSettled([prepare(), prepare(1, other)]);
  expect(operations.filter((op) => op === "TransactWriteItems")).toHaveLength(2);
  expect(results.filter((result) => result.status === "rejected")).toEqual([
    {
      status: "rejected",
      reason: expect.objectContaining({
        stderr: expect.stringContaining("Release pointer changed"),
      }),
    },
  ]);
  const winner = results[0]!.status === "fulfilled" ? fresh : alternative;
  const after = await status();
  expect(after).toMatchObject({ generation: 2, hostFingerprint: [old, winner] });
  expect(after.audit).toEqual([
    ...before.audit,
    expect.objectContaining({
      generation: 2,
      state: expect.objectContaining({ hostFingerprint: [old, winner] }),
    }),
  ]);
  expect(transactions).toHaveLength(2);
}, 15_000);

it("blocks a shared rollout when only Game prepared and Motion lost its CAS", async () => {
  using gameRoot = tempDirectory("rotate-game-");
  using motionRoot = tempDirectory("rotate-motion-");
  await using game = await hostRotation(gameRoot.path, overlay.partition);
  await using motion = await hostRotation(motionRoot.path, TEST_MOTION_PARTITION);
  await game.run(game.args);
  await motion.run(motion.args);
  const gameCommands = rotationCommands(game);
  const motionCommands = rotationCommands(motion);
  await gameCommands.prepare();
  motion.conflict();
  await expect(motionCommands.prepare()).rejects.toMatchObject({
    stderr: expect.stringContaining("changed"),
  });
  await gameCommands.preflight();
  await expect(motionCommands.preflight()).rejects.toMatchObject({
    stderr: expect.stringContaining("descriptor SHA"),
  });
  await gameCommands.check();
  await motionCommands.check();
  expect(await motionCommands.status()).toMatchObject({
    generation: 1,
    hostFingerprint: [motion.old],
  });
  await game.proof(game.old, 2, game.version);
  await gameCommands.finish(2);
  expect(await gameCommands.status()).toMatchObject({ generation: 3, hostFingerprint: [game.old] });
}, 20_000);

it("binds fixed Game to its bundled Motion registry and accepts the original Test image on abort", async () => {
  using temp = tempDirectory("fixed-game-");
  await using fixture = await hostRotation(temp.path, fixed);
  const { run, args, old, version, proof, receipt } = fixture;
  const { check, prepare, finish, status } = rotationCommands(fixture);
  await run(args);
  const registry = join(temp.path, "registry.json");
  for (const invalid of [
    { motionDelivery: "import-map" },
    { sharedSessionCookies: { motion: "omm_session" } },
    {
      products: [
        { name: "motion", serviceUrl: "https://wrong.invalid" },
        fixedRegistry.products[1],
      ],
    },
  ]) {
    await writeJson(registry, { ...fixedRegistry, ...invalid });
    await expect(prepare()).rejects.toMatchObject({
      stderr: expect.stringContaining("bundled Motion"),
    });
  }
  await writeJson(registry, fixedRegistry);
  await check();
  await prepare();
  await proof(old, 2, version);
  const design = readFileSync(receipt, "utf8");
  writeFileSync(receipt, design.replace("Design gateway", "OGSD gateway"));
  await expect(finish(2)).rejects.toMatchObject({ stderr: expect.stringContaining("receipt") });
  writeFileSync(
    receipt,
    design.replace("Design gateway", "Test gateway").replace("Motion " + source, ""),
  );
  await finish(2);
  expect(await status()).toMatchObject({ generation: 3, hostFingerprint: [old] });
}, 20_000);
