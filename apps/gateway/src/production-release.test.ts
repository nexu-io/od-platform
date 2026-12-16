import { motionStartupReader } from "./motion-document.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { production, imageRollout } from "../../../registry/production-release.ts";
import { motionReleaseBase } from "../../../registry/motion-delivery.ts";
import {
  artifact,
  body,
  payload,
  documentHost,
  writeJson,
} from "../../../scripts/lib/motion-release-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { productionRelease } from "../../../scripts/releases/production-release.ts";
import { readAppArchivePrefix, readArchiveSettings, readPointerSettings } from "./env.ts";
import { createGateway } from "./app.ts";
import { FilePointerStore } from "./pointers/file.ts";
import { initialPointer, PointerConflict } from "./pointers/model.ts";
import { digest } from "./motion-metadata.ts";
import { productionRegistry, signedRelease } from "./production-release.ts";

const image = "sha256:" + "a".repeat(64);
const settings = {
  OD_PROD_APP_DELIVERY: "1",
  OD_DEPLOYMENT_ENV: "prod",
  OD_RELEASE_DIGEST: image,
  OD_ASSET_ARCHIVE_BUCKET: production.bucket,
  OD_ASSET_ARCHIVE_REGION: production.region,
  OD_APP_ARCHIVE_PREFIX: production.prefix,
  AWS_ROLE_ARN: production.archiveReader,
  AWS_WEB_IDENTITY_TOKEN_FILE: "/projected/token",
  AWS_PROFILE: undefined,
  AWS_DEFAULT_PROFILE: undefined,
  OD_POINTER_DDB_ENABLED: "1",
  OD_POINTER_DDB_TABLE: production.table,
  OD_POINTER_DDB_REGION: production.region,
  OD_POINTER_DDB_READ_ROLE_ARN: production.pointerReader,
};
function configure() {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
}
afterEach(() => vi.unstubAllEnvs());
it("preserves the existing production shell archive without product delivery", () => {
  configure();
  for (const name of Object.keys(settings))
    if (
      name.startsWith("OD_POINTER") ||
      name.startsWith("OD_APP") ||
      name === "OD_PROD_APP_DELIVERY"
    )
      vi.stubEnv(name, undefined);
  expect(readArchiveSettings()).toMatchObject({
    bucket: production.bucket,
    roleArn: production.archiveReader,
  });
  expect(readPointerSettings()).toBeUndefined();
  expect(readAppArchivePrefix()).toBeUndefined();
});
it("admits only the dedicated production readers", () => {
  configure();
  expect(readAppArchivePrefix()).toBe(production.prefix);
  expect(readPointerSettings()).toEqual({
    region: production.region,
    table: production.table,
    roleArn: production.pointerReader,
    webIdentityTokenFile: settings.AWS_WEB_IDENTITY_TOKEN_FILE,
  });
  expect(readArchiveSettings()).toMatchObject({
    bucket: production.bucket,
    roleArn: production.archiveReader,
  });
});
it.each([
  ["OD_PROD_APP_DELIVERY", undefined],
  ["OD_DEPLOYMENT_ENV", "test"],
  ["OD_DEPLOYMENT_ENV", "staging"],
  ["OD_APP_ARCHIVE_PREFIX", "app-releases/test/"],
  ["OD_ASSET_ARCHIVE_BUCKET", production.bucket.replace("prod", "test")],
  ["OD_ASSET_ARCHIVE_REGION", "us-west-2"],
  ["OD_POINTER_DDB_REGION", "us-east-1 "],
  ["OD_POINTER_DDB_TABLE", "refly-test-od-release-pointers"],
  ["OD_POINTER_DDB_READ_ROLE_ARN", production.archiveReader],
  ["AWS_ROLE_ARN", production.pointerReader],
  ["AWS_PROFILE", "test"],
  ["AWS_WEB_IDENTITY_TOKEN_FILE", undefined],
  ["OD_APP_STORE", "/local"],
  ["OD_MOTION_STORE", "/local"],
  ["OD_POINTER_DDB_ENABLED", "0"],
  ["OD_RELEASE_DIGEST", undefined],
  ["OD_GAME_SIGNING_KID", "pilot"],
  ["OD_TRAFFIC_DRILL_ENABLED", "1"],
  ["OD_OGSD_GAME_MOUNT", "1"],
] as const)("rejects invalid production %s", (name, value) => {
  configure();
  vi.stubEnv(name, value);
  expect(readPointerSettings).toThrow(/production|signing/i);
  expect(readAppArchivePrefix).toThrow(/production|signing/i);
  expect(readArchiveSettings).toThrow(/production|signing/i);
});
const registry = {
  motionDelivery: "import-map" as const,
  appDelivery: ["game"],
  products: ["motion", "game"].map((name) => ({ name, serviceUrl: "http://" + name + ".example" })),
};
it.each([
  { gameTestPartition: "game-mount-1214" },
  { appDelivery: ["design"] },
  { links: { gameTestFixture: "/game/app" } },
  { appDelivery: ["game-mount-test"] },
])("rejects non-production registry %j", (overrides) => {
  expect(() => productionRegistry({ ...registry, ...overrides })).toThrow(
    "production product registry",
  );
});
const keys = new Map(["game", "motion"].map((app) => [app, generateKeyPairSync("ed25519")]));
async function key(app: string) {
  return keys.get(app)!.publicKey.export({ format: "pem", type: "spki" }).toString();
}
async function build(root: string, app: string, hostFingerprint: string, source = body.source) {
  const metadata = {
    ...body,
    source,
    manifest: { ...body.manifest, name: app },
    environment: "prod",
    hostFingerprint,
  };
  const { version, artifactDir } = await artifact(root, metadata);
  const release = { ...metadata, version };
  const signature = sign(
    null,
    Buffer.from("od-platform:prod:" + app + ":" + version),
    keys.get(app)!.privateKey,
  ).toString("base64");
  const envelope = { release, signature };
  await writeJson(join(artifactDir, "release.json"), envelope);
  return { version, artifactDir, envelope };
}
it("rejects cross-product signing keys, non-production graphs and tampering", async () => {
  using temp = tempDirectory("od-sign-");
  const { envelope } = await build(temp.path, "game", digest("host"));
  await expect(signedRelease(envelope, "game", () => key("motion"))).rejects.toThrow("signature");
  for (const environment of ["test", "staging", undefined]) {
    await expect(
      signedRelease({ ...envelope, release: { ...envelope.release, environment } }, "game", key),
    ).rejects.toThrow("production metadata");
  }
  await expect(
    signedRelease(
      { ...envelope, release: { ...envelope.release, hostFingerprint: digest("other") } },
      "game",
      key,
    ),
  ).rejects.toThrow("metadata");
});

it.each(["motion", "game"])(
  "isolates a bad %s graph while serving the other current release",
  async (bad) => {
    using temp = tempDirectory("od-prod-");
    const fingerprint = await documentHost(temp.path);
    const objects = new Map<string, string>();
    async function reader(app: string) {
      const { version, envelope } = await build(temp.path, app, fingerprint);
      const base = "/" + production.prefix + app + "/" + version + "/";
      objects.set(
        base + "release.json",
        JSON.stringify(
          app === bad ? { ...envelope, signature: Buffer.alloc(64).toString("base64") } : envelope,
        ),
      );
      const pointer = {
        ...initialPointer({ environment: "prod", app }),
        generation: 2,
        approval: "approved",
        stable: digest("previous"),
        emergencyFallback: digest("previous"),
        candidate: version,
        rolloutId: imageRollout(image),
        hostFingerprint: [fingerprint],
        weight: 100,
      };
      return { version, pointer, read: async () => pointer };
    }
    const motion = await reader("motion");
    const game = await reader("game");
    const gateway = () =>
      createGateway({
        registry,
        deployment: "prod",
        releaseId: image,
        shellDir: temp.path,
        productionKeys: key,
        motionPointer: motion.read,
        appPointers: new Map([["game", game.read]]),
        appArchive: async (_, path) => {
          const text = objects.get(path);
          return text
            ? new Response(text, {
                headers: {
                  "Content-Length": String(Buffer.byteLength(text)),
                  "x-amz-checksum-sha256": Buffer.from(digest(text), "hex").toString("base64"),
                },
              })
            : new Response(null, { status: 404 });
        },
      });
    const app = gateway();
    const healthy = bad === GAME_PRODUCT ? motion : game;
    const path = healthy === motion ? "/motion/explore" : "/game/app/";
    const response = await app.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-od-release")).toBe(image);
    expect(await response.text()).toContain(healthy.version);
    expect(
      (await app.request(bad === GAME_PRODUCT ? "/game/app/" : "/motion/explore")).status,
    ).toBe(503);
    objects.set(
      "/" + production.prefix + healthy.pointer.app + "/" + healthy.version + "/files/App.js",
      "corrupt",
    );
    expect(
      (await app.request(motionReleaseBase(healthy.version, healthy.pointer.app) + "App.js"))
        .status,
    ).toBe(503);
    objects.set(
      "/" + production.prefix + healthy.pointer.app + "/" + healthy.version + "/files/App.js",
      payload,
    );
    expect(
      await (
        await app.request(motionReleaseBase(healthy.version, healthy.pointer.app) + "App.js")
      ).text(),
    ).toBe(payload);
    const current = { ...healthy.pointer };
    for (const invalid of [
      { environment: "test" },
      { app: "game-mount-test" },
      { stable: "b4" },
      { rolloutId: imageRollout("sha256:" + digest("other")) },
      { hostFingerprint: [digest("other")] },
    ]) {
      Object.assign(healthy.pointer, current, invalid);
      expect((await gateway().request(path)).status).toBe(503);
    }
  },
);

it.each(["game", "motion"])(
  "archives and activates %s with independent CAS and read-only status",
  async (app) => {
    using temp = tempDirectory("od-cli-");
    const shell = join(temp.path, "shell");
    const fingerprint = await documentHost(shell);
    const previous = await build(temp.path, app, fingerprint);
    const next = await build(temp.path, app, fingerprint, "b".repeat(40));
    const config = join(temp.path, "registry.json");
    await writeJson(config, registry);
    const store = new FilePointerStore(join(temp.path, "store"), { environment: "prod", app });
    const objects = new Map<string, string>();
    const io = {
      key,
      authorize: vi.fn<(role: string) => Promise<void>>(async (_role: string) => {}),
      store: vi.fn<() => FilePointerStore>(() => store),
      object: vi.fn<(path: string, file: string, hash: string, write?: boolean) => Promise<void>>(
        async (path: string, file: string, hash: string, write = true) => {
          if (write) {
            if (digest(await readFile(file)) !== hash) throw new Error("checksum");
            objects.set(path, hash);
          }
          if (objects.get(path) !== hash) throw new Error("missing archive");
        },
      ),
    };
    const scope = ["--environment", "prod", "--app", app];
    const run = (...args: string[]) => productionRelease([...scope, ...args], io);
    const archive = ["archive", "--approval", "review", "--artifact"];
    const activate = [
      "activate",
      "--host",
      shell,
      "--registry",
      config,
      "--previous",
      previous.artifactDir,
      "--candidate",
      next.artifactDir,
      "--x-od-release",
      image,
      "--approval",
      "review",
      "--actor",
      "owner",
      "--reason",
      "launch",
      "--expect-generation",
      "0",
    ];
    await expect(run(...activate)).rejects.toThrow("dry-run");
    await expect(run(...archive, next.artifactDir)).rejects.toThrow("dry-run");
    await expect(run(...activate, "--write-production", "--dry-run")).rejects.toThrow("dry-run");
    await expect(run("status", "--write-production")).rejects.toThrow("read-only");
    await run(...activate, "--dry-run");
    await run(...archive, next.artifactDir, "--dry-run");
    expect(io.authorize).not.toHaveBeenCalled();
    expect(io.store).not.toHaveBeenCalled();
    expect(io.object).not.toHaveBeenCalled();
    await expect(run(...activate, "--write-production")).rejects.toThrow("missing archive");
    for (const { artifactDir } of [previous, next])
      await run(...archive, artifactDir, "--write-production");
    expect([...objects.keys()].every((k) => k.startsWith(production.prefix + app + "/"))).toBe(
      true,
    );
    expect(io.authorize).toHaveBeenCalledWith("refly-prod-od-" + app + "-artifact-publisher");
    const before = new Map(objects);
    await run(...activate, "--write-production");
    expect(await run("status")).toMatchObject({
      generation: 1,
      app,
      stable: previous.version,
      emergencyFallback: previous.version,
      candidate: next.version,
      hostFingerprint: [fingerprint],
      "x-od-release": image,
    });
    await expect(run(...activate, "--write-production")).rejects.toThrow(PointerConflict);
    expect(io.authorize).toHaveBeenCalledWith(production.table + "-status");
    expect(io.authorize).toHaveBeenCalledWith("refly-prod-od-" + app + "-pointer-publisher");
    expect(objects).toEqual(before);
    const second = activate.slice(0, -1).concat("1");
    await expect(run(...second, "--write-production")).rejects.toThrow("Previous graph");
    const other = await build(temp.path, app, digest("wrong host"));
    await expect(
      run(
        ...second.map((arg) => (arg === next.artifactDir ? other.artifactDir : arg)),
        "--dry-run",
      ),
    ).rejects.toThrow("host mismatch");
    expect((await store.read()).audit).toHaveLength(1);
  },
);

it("bounds stalled production reads inside the sibling lease", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const read = motionStartupReader(
      async () => undefined,
      "/unused",
      { products: [] },
      () => new Promise(() => {}),
      GAME_PRODUCT,
      "prod",
      image,
    );
    const pending = read();
    await vi.advanceTimersByTimeAsync(4000);
    expect((await pending)()).toEqual({ mismatch: true, unavailable: true });
  } finally {
    vi.useRealTimers();
  }
});
