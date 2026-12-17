import { expect, it } from "vitest";
import { registry } from "../../../scripts/lib/motion-release-fixture.ts";
import { TEST_MOTION_PARTITION } from "../../../registry/motion-delivery.ts";
import { createGateway } from "./app.ts";
import { productionRegistry } from "./production-release.ts";
import { archiveProducts } from "./app-artifact-archive.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import { motionTestKey, mountedReader } from "./game-mount.ts";
import { initialPointer } from "./pointers/model.ts";
import { parseRegistry, publishRegistry } from "./registry.ts";

const table = "refly-test-od-release-pointers";
const partition = "motion-mount-shared-test";
const remote = { ...registry, motionTestPartition: TEST_MOTION_PARTITION } as const;
const test = {
  deployment: "test",
  shellDir: "shell",
  registry: remote,
  appArchive: async () => new Response(),
};

it("keeps remote Motion private, explicit, isolated and Test only", async () => {
  expect(publishRegistry(parseRegistry(JSON.stringify(remote)))).toEqual({
    products: [{ name: "motion" }],
  });
  for (const invalid of [
    { motionDelivery: undefined },
    { motionTestPartition: "motion" },
    { motionTestPartition: "game-mount-shared-test" },
  ])
    expect(() => parseRegistry(JSON.stringify({ ...remote, ...invalid }))).toThrow(
      "motionTestPartition",
    );
  expect(() => createGateway({ ...test, registry })).toThrow("OD_MOTION_STORE");
  expect(() => createGateway(test)).toThrow("Test Motion archive");
  for (const changes of [
    { deployment: "prod" },
    { deployment: "local" },
    { motionStore: "disk" },
    { appStore: "disk" },
  ])
    expect(() => createGateway({ ...test, ...changes })).toThrow("Test Motion archive");
  expect(() => createGateway({ registry: remote, deployment: "test" })).toThrow(
    "Test Motion archive",
  );
  for (const [key, env, name, region] of [
    ["motion", "test", table, "us-east-1"],
    [partition, "prod", table, "us-east-1"],
    [partition, "test", "other", "us-east-1"],
    [partition, "test", table, "other"],
  ] as const)
    expect(() => motionTestKey(key, env, name, region)).toThrow("Invalid Test Motion pointer");
  const key = motionTestKey(partition, "test", table, "us-east-1");
  const current = initialPointer({ app: key, environment: "test" });
  const read = mountedReader("motion", key, async () => current);
  await expect(read()).rejects.toThrow("Missing isolated Motion pointer");
  current.generation = 1;
  await expect(read()).resolves.toMatchObject({ app: "motion", generation: 1 });
  current.app = "motion";
  await expect(read()).rejects.toThrow("Missing isolated Motion pointer");
});

it("rejects a stray Test partition even without Motion delivery", () => {
  const broken: typeof registry = {
    motionTestPartition: TEST_MOTION_PARTITION,
    appDelivery: ["game"],
    products: [{ name: "game", serviceUrl: "https://game.invalid" }],
  };
  const mount = {
    ...motionMount,
    production: true as const,
    exitOrigin: overlay.origin,
    gameService: overlay.service,
  };
  expect(() => archiveProducts({ ...test, mount, registry: broken }, undefined, false)).toThrow(
    "Test Motion archive",
  );
  expect(() => productionRegistry(broken)).toThrow("Invalid production product registry");
  expect(() => productionRegistry(remote)).toThrow("Invalid production product registry");
});
