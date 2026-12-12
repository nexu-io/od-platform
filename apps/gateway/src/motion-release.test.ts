import { STAGING_GAME_SERVICE } from "../../../registry/staging-release.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  MOTION_RELEASE_SCRIPT,
  MOTION_RELEASES_PATH,
  MOTION_PRODUCT,
  SHARED_BUILD_FILE,
  sharedSpecifiers,
} from "../../../registry/motion-delivery.ts";
import { STARTUP_ASSET } from "../../../registry/document-startup.ts";
import { shellOffer } from "../../shell/src/shell-offer.ts";
import { debugIdBanner, type SymbolManifest } from "../../../scripts/lib/symbol-manifest.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { appArtifactArchive } from "./app-artifact-archive.ts";
import { createGateway } from "./app.ts";
import { createStatisticsConsent, type ConsentRecord } from "./statistics-consent.ts";
import { consentKeys } from "./statistics-consent-keys.ts";
import {
  STATISTICS_CONSENT_PATH,
  STATISTICS_CONSENT_ORIGIN,
  type StatisticsConsentStatus,
} from "../../../registry/statistics-consent.ts";
import { motionStartupReader, type MotionStartupReader } from "./motion-document.ts";
import { digest, readMotionHost } from "./motion-metadata.ts";
import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import {
  initialPointer,
  readState,
  type CurrentPointer,
  type ReleaseAudience,
} from "./pointers/model.ts";
import { FilePointerStore, readMotionFilePointer } from "./pointers/file.ts";
import { publishRegistry, type GatewayRegistry } from "./registry.ts";

const fixtureEnv = {
  PATH: `${resolve("scripts/fixtures/attestation")}:${dirname(process.execPath)}:/usr/bin:/bin`,
  FIXTURE_SIGNER: "ci",
};

const loading = { version: "1", html: '<div role="status">Opening…</div>', css: "" };
const remoteLoading = { ...loading, html: '<div role="status">Remote opening…</div>' };
const registry: GatewayRegistry = {
  motionDelivery: "import-map",
  products: [{ name: "motion", serviceUrl: "http://motion.example" }],
};
const facade = {
  "react-router": "/assets/router-11111111.js",
  "@opendesignai/shell-sdk/react": "/assets/sdk-react-22222222.js",
  "react-dom": "/assets/dom-33333333.js",
  "react/jsx-runtime": "/assets/jsx-runtime-44444444.js",
};
const debugId = randomUUID();
const payload = `${debugIdBanner(debugId)}\nexport function mount() {}\n//# debugId=${debugId}\n`;
const audio = "fixture audio";
const css = { "app.css": digest(""), "route.css": digest("") };
const route = { modules: ["App.js"], styles: Object.keys(css), preload: ["App.js"] };
const body = {
  schema: 1,
  source: "a".repeat(40),
  entry: "App.js",
  entryStyles: ["app.css"],
  routes: { default: route, explore: route, editor: route },
  manifest: {
    specVersion: "1",
    name: "motion",
    title: "Motion",
    version: "1.0.0",
    od: {
      kind: "product",
      capabilities: ["chrome@1"],
      app: { mount: { expose: "./App", version: "1" } },
    },
  },
  files: { "App.js": digest(payload), ...css, "clip.m4a": digest(audio) },
  shared: {
    react: "^19.0.0",
    "react-dom/client": "^19.0.0",
    "react-router": "^19.0.0",
    "@opendesignai/shell-sdk/react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react/jsx-runtime": "^19.0.0",
  },
};

function modulePreloads(markup: string) {
  return [...markup.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map(([, href]) => href);
}

async function writeJson(file: string, data: unknown) {
  await writeFile(file, JSON.stringify(data));
}

async function artifact(
  root: string,
  metadata: typeof body & { manifest: { od: { app: { loading?: typeof loading } } } },
  content = payload,
) {
  const version = digest(JSON.stringify(metadata));
  const artifactDir = join(root, version);
  await mkdir(join(artifactDir, "files"), { recursive: true });
  await writeJson(join(artifactDir, "release.json"), { ...metadata, version });
  await writeFile(join(artifactDir, "files", "App.js"), content);
  for (const style of route.styles) await writeFile(join(artifactDir, "files", style), "");
  await writeFile(join(artifactDir, "files", "clip.m4a"), audio);
  return { version, artifactDir };
}

async function host(
  shell: string,
  version: string,
  offering = shellOffer(),
  file = "shared-12345678.js",
) {
  const url = `/assets/${file}`;
  await mkdir(join(shell, "assets"), { recursive: true });
  await writeFile(join(shell, url), payload);
  const named: Partial<Record<(typeof sharedSpecifiers)[number], string>> = facade;
  const imports = Object.fromEntries(
    sharedSpecifiers.map((name) => [name, { url: named[name] ?? url, version }]),
  );
  const files = { [url]: digest(payload) };
  for (const href of Object.values(facade)) {
    await writeFile(join(shell, href), payload);
    files[href] = digest(payload);
  }
  const metadata = {
    schema: 1,
    imports,
    offers: { connected: offering, standalone: offering },
    files,
  };
  await writeJson(join(shell, SHARED_BUILD_FILE), {
    ...metadata,
    fingerprint: digest(JSON.stringify(metadata)),
  });
}

it("rejects installation of a release with an accidental source map", async () => {
  using temp = tempDirectory("od-motion-public-map-");
  const { artifactDir } = await artifact(temp.path, body);
  const store = join(temp.path, "store");
  await writeFile(join(artifactDir, "files", "App.js.map"), "fixture");
  const result = spawnSync(
    process.execPath,
    ["scripts/releases/motion-release.ts", "install", "--artifact", artifactDir, "--store", store],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Source map in public artifact");
  expect((await readMotionFilePointer(store, MOTION_PRODUCT)).stable).toBe("b4");
});

it("binds each document to one release and keeps old URLs available across rollbacks", async () => {
  using temp = tempDirectory("od-motion-");
  const store = join(temp.path, "store");
  const shellDir = join(temp.path, "shell");
  const rolling = join(temp.path, "rolling");
  const registryFile = join(temp.path, "registry.json");
  await writeJson(registryFile, registry);
  await host(shellDir, "19.2.9");
  await host(rolling, "20.0.0");
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"><script type="module" src="/assets/main-AAAAAAAA.js"></script></head><div id="root"></div>',
  );
  const localMount = "/assets/App-AAAAAAAA.js";
  const localExplore = "/assets/Explore-AAAAAAAA.js";
  const localCss = "/assets/Explore-AAAAAAAA.css";
  for (const path of [localMount, localExplore, localCss])
    await writeFile(join(shellDir, path), payload);
  await writeJson(join(shellDir, STARTUP_ASSET), {
    other: { loading, preload: [] },
    motion: {
      loading,
      preload: [localMount],
      explore: {
        schema: 1,
        shellEntry: "/assets/main-AAAAAAAA.js",
        mount: localMount,
        mountPreload: localMount,
        explore: localExplore,
        explorePreload: localExplore,
        assets: [localMount, localExplore, localCss].map((path, index) => ({
          path,
          bytes: Buffer.byteLength(payload),
          gzipBytes: 40,
          depth: index < 2 ? 0 : 1,
          routeOnly: index !== 0,
        })),
      },
    },
  });
  const a = await artifact(temp.path, body);
  const b = await artifact(temp.path, {
    ...body,
    source: "b".repeat(40),
    manifest: {
      ...body.manifest,
      od: { ...body.manifest.od, app: { ...body.manifest.od.app, loading: remoteLoading } },
    },
  });
  const release = (...args: string[]) => [
    "scripts/releases/motion-release.ts",
    ...args,
    "--store",
    store,
  ];
  const unsignedInstall = spawnSync(
    process.execPath,
    release("install", "--artifact", a.artifactDir),
    {
      encoding: "utf8",
      env: { ...fixtureEnv, FIXTURE_ATTESTATION: "missing" },
    },
  );
  expect(unsignedInstall.status).toBe(1);
  expect(unsignedInstall.stderr).toContain("App release provenance verification failed");
  for (const { artifactDir } of [a, b]) {
    execFileSync(process.execPath, release("install", "--artifact", artifactDir), {
      env: fixtureEnv,
    });
  }
  let generation = 0;
  const activate = (from: string, to: string, ...extra: string[]) =>
    release(
      "activate",
      "--expect",
      from,
      "--environment",
      "local",
      "--expect-generation",
      String(generation),
      "--approval",
      "test-approval",
      "--to",
      to,
      "--host",
      shellDir,
      "--registry",
      registryFile,
      "--actor",
      "test",
      "--reason",
      "verify release lifecycle",
      ...extra,
    );
  const wrongSigner = spawnSync(process.execPath, activate("b4", a.version), {
    encoding: "utf8",
    env: { ...fixtureEnv, FIXTURE_SIGNER: "foreign" },
  });
  expect(wrongSigner.status).toBe(1);
  expect(wrongSigner.stderr).toContain("App release provenance verification failed");
  expect((await readMotionFilePointer(store, MOTION_PRODUCT)).generation).toBe(0);
  const switchTo = (from: string, to: string, ...extra: string[]) => {
    const result = spawnSync(process.execPath, activate(from, to, ...extra), {
      encoding: "utf8",
      env: fixtureEnv,
    });
    expect(result.status).toBe(0);
    generation++;
    return result.stderr;
  };
  const refused = spawnSync(process.execPath, activate("b4", a.version, "--host", rolling), {
    encoding: "utf8",
    env: fixtureEnv,
  });
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("host provides 20.0.0");
  await host(rolling, "19.2.9", { ...shellOffer(), capabilities: [] });
  const refusedOffer = spawnSync(process.execPath, activate("b4", a.version, "--host", rolling), {
    encoding: "utf8",
    env: fixtureEnv,
  });
  expect(refusedOffer.status).toBe(1);
  expect(refusedOffer.stderr).toContain("missing-required-capabilities");
  expect((await readMotionFilePointer(store, MOTION_PRODUCT)).stable).toBe("b4");

  const releaseId = `sha256:${"d".repeat(64)}`;
  const releaseMeta = `<meta name="od-release" content="${releaseId}">`;
  const app = createGateway({
    registry,
    shellDir,
    motionStore: store,
    releaseId,
    shellHeaders: {
      preconnectOrigins: [],
      originAgentCluster: false,
      documentHeaders: {
        "Content-Security-Policy": "default-src 'self'; script-src-elem 'self', script-src 'self'",
      },
    },
  });
  await host(rolling, "19.2.9", shellOffer(), "shared-87654321.js");
  const missingShared = spawnSync(process.execPath, activate("b4", a.version, "--host", rolling), {
    encoding: "utf8",
    env: fixtureEnv,
  });
  expect(missingShared.status).toBe(1);
  expect(missingShared.stderr).toContain("missing shared asset");
  for (const [dir, file] of [
    [shellDir, "shared-87654321.js"],
    [rolling, "shared-12345678.js"],
  ] as const) {
    const target = join(dir, "assets");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, file), payload);
  }
  expect(switchTo("b4", a.version, "--host", rolling)).toContain("missing-receipt");
  const settings = await app.request("/settings");
  const html = await settings.text();
  const map = /<script type="importmap">(.*?)<\/script>/.exec(html)?.[1] ?? "";
  const trial = createGateway({
    registry,
    shellDir,
    motionStore: store,
    shellHeaders: { preconnectOrigins: [], originAgentCluster: false, reportShellCsp: true },
  });
  const trialPage = await trial.request("/settings");
  const policy = trialPage.headers.get("Content-Security-Policy-Report-Only");
  const nonce = policy?.match(/'nonce-([^']+)'/u)?.[1];
  expect(nonce).toBeTruthy();
  expect(await trialPage.text()).toContain(
    `<script type="importmap" nonce="${nonce}">${map}</script>`,
  );
  expect(map).toContain(a.version);
  expect(map).not.toContain(releaseId);
  expect(html).toContain(releaseMeta);
  expect(settings.headers.get("x-od-release")).toBe(releaseId);
  expect(html.indexOf(map)).toBeLessThan(html.indexOf('type="module"'));
  expect(html).toContain(MOTION_RELEASE_SCRIPT);
  expect(html).not.toContain("modulepreload");
  const cspHash = `'sha256-${createHash("sha256").update(map).digest("base64")}'`;
  expect(
    settings.headers
      .get("Content-Security-Policy")
      ?.split(",")
      .map((value) => value.match(/'sha256-[^']+'/g)),
  ).toEqual([[cspHash], [cspHash]]);
  expect(await (await app.request("/__od/registry")).text()).not.toContain(a.version);

  const noStartup = await (await app.request("/motion/explore")).text();
  expect(noStartup).toContain('<div id="root"></div>');
  expect(noStartup).not.toContain("data-od-startup-route");
  expect(noStartup).not.toContain("data-od-startup-style");

  const receiptDir = join(temp.path, "symbol-receipts");
  await mkdir(receiptDir);
  await writeJson(join(receiptDir, b.version + ".json"), {
    schema: 1,
    release: { product: MOTION_PRODUCT, digest: b.version, source: "b".repeat(40) },
    verification: "map-mismatch",
  });
  expect(switchTo(a.version, b.version, "--symbol-receipts-dir", receiptDir)).toContain(
    "map-mismatch",
  );
  const products = [...registry.products, { name: "other", serviceUrl: "http://other.example" }];
  const home = "/motion/explore";
  const routeMarker = '<div data-od-startup="motion" data-od-startup-route="explore">';
  for (const [gateway, expectedLoading] of [
    [createGateway({ registry: { products, home }, shellDir }), loading],
    [
      createGateway({ registry: { ...registry, products, home }, shellDir, motionStore: store }),
      remoteLoading,
    ],
  ] as const) {
    for (const path of [
      "/",
      "/motion/explore",
      "/motion/explore/",
      "/explore",
      "/explore/",
      "/?utm_source=fixture",
      "/?od_entry_source=fixture",
      "/?checkout=success",
      "/?checkout=cancel",
      "/motion/explore?lang=ja",
      "/explore?checkout=success",
    ]) {
      const response = await gateway.request(path, { headers: { accept: "text/html" } });
      const markup = await response.text();
      expect(response.status).toBe(200);
      expect(markup).toContain(routeMarker + expectedLoading.html + "</div>");
      expect(markup.match(/<div data-od-startup=/g)).toHaveLength(1);
    }
    for (const path of [
      "/motion",
      "/motion/",
      "/editor",
      "/motion/editor/p1",
      "/assets",
      "/motion/assets",
      "/motion/studios/game",
      "/studios/game",
      "/motion/explore/video",
      "/explore/video",
      "/motion/Explore",
      "/motion/templates",
      "/?page=editor",
      "/?project=p1",
      "/?session=s1",
      "/motion/explore?page=editor",
      "/motion/explore?editor=p1",
      "/motion/explore?hostChrome=1",
      "/?utm_source=fixture&templates=1",
      "/motion/?page=explore",
      "/motion/explore?project=p1",
      "/explore?session=s1",
      "/motion/explore?template=t1",
      "/motion/explore?templates=1",
      "/motion/explore?embed=1",
      "/motion/explore?embed=0&embed=1",
      "/motion/explore?hostChrome=0&hostChrome=1",
      "/motion/explore?templates=0&templates=1",
      "/explore?hostChrome=1",
      "/?utm_source=fixture&embed=1",
      "/?unknown=1",
    ]) {
      const markup = await (
        await gateway.request(path, { headers: { accept: "text/html" } })
      ).text();
      expect({
        path,
        wrapper: markup.includes('<div data-od-startup="motion">' + expectedLoading.html),
      }).toEqual({ path, wrapper: true });
      expect(markup).not.toContain("data-od-startup-route");
    }
    for (const path of ["/settings", "/settings/account"]) {
      const markup = await (await gateway.request(path)).text();
      expect(markup).not.toContain("<div data-od-startup=");
    }
    const legacySettings = await (await gateway.request("/?page=settings")).text();
    expect(legacySettings).not.toContain("data-od-startup-route");
    expect(legacySettings.includes('<div data-od-startup="motion">')).toBe(
      expectedLoading === remoteLoading,
    );
    const otherProduct = await (await gateway.request("/other/explore")).text();
    expect(otherProduct).toContain('<div data-od-startup="other">');
    expect(otherProduct).not.toContain("data-od-startup-route");
  }
  for (const alternateHome of [
    "/motion/assets",
    "/other/explore",
    "/motion/explore?embed=1",
    "/motion/explore#project/p1",
  ]) {
    for (const gateway of [
      createGateway({ registry: { products, home: alternateHome }, shellDir }),
      createGateway({
        registry: { ...registry, products, home: alternateHome },
        shellDir,
        motionStore: store,
      }),
    ]) {
      const markup = await (await gateway.request("/")).text();
      expect(markup).toContain("<div data-od-startup=");
      expect(markup).not.toContain("data-od-startup-route");
    }
  }
  const defaultHome = await (await app.request("/")).text();
  expect(defaultHome).toContain('<div data-od-startup="motion">' + remoteLoading.html);
  expect(defaultHome).not.toContain("data-od-startup-route");

  const exploreProduct = createGateway({
    registry: {
      ...registry,
      products: [...products, { name: "explore", serviceUrl: "http://explore.example" }],
      home,
    },
    shellDir,
    motionStore: store,
  });
  expect(await (await exploreProduct.request("/explore")).text()).not.toContain(
    "<div data-od-startup=",
  );
  const explore = await (await app.request("/motion/explore")).text();
  expect(explore).toContain(routeMarker);
  expect(explore).toContain('/app.css">');
  expect(explore).toContain('/route.css" crossorigin>');
  expect(explore).not.toContain(localExplore);
  expect(explore).not.toContain(localCss);
  expect(modulePreloads(explore)).toEqual([
    `/__od/motion/${b.version}/App.js`,
    facade["react-router"],
    facade["@opendesignai/shell-sdk/react"],
    facade["react-dom"],
  ]);
  const editor = await (await app.request("/motion/editor")).text();
  expect(modulePreloads(editor)).toEqual([`/__od/motion/${b.version}/App.js`]);
  const asset = await app.request(`/__od/motion/${a.version}/App.js`);
  expect(await asset.text()).toBe(payload);
  expect(asset.headers.get("Content-Type")).toMatch(/^text\/javascript/);
  expect(asset.headers.get("Cache-Control")).toContain("immutable");
  expect(
    (await app.request(`/__od/motion/${a.version}/missing.js`)).headers.get("Cache-Control"),
  ).toBe("no-store");

  const sound = await app.request(`/__od/motion/${a.version}/clip.m4a`);
  expect(sound.headers.get("Content-Type")).toBe("audio/mp4");
  expect(await sound.text()).toBe(audio);
  await writeFile(join(rolling, "index.html"), await readFile(join(shellDir, "index.html")));
  const other = createGateway({ registry, shellDir: rolling, motionStore: store });
  expect((await other.request("/assets/shared-12345678.js")).status).toBe(200);
  expect((await app.request("/assets/shared-87654321.js")).status).toBe(200);
  await writeJson(join(receiptDir, a.version + ".json"), {});
  expect(switchTo(b.version, a.version, "--symbol-receipts-dir", receiptDir)).toContain(
    "missing-metadata",
  );
  await host(shellDir, "20.0.0");
  const mismatch = await (await app.request("/motion/explore")).text();
  expect(mismatch).toContain("od-motion-release-mismatch");
  expect(mismatch).toContain(releaseMeta);
  expect(mismatch).not.toContain(localExplore);
  expect(mismatch).not.toContain(localCss);
  switchTo(a.version, "b4");
  const fallback = await (await app.request("/motion/explore")).text();
  expect(fallback).not.toContain('type="importmap"');
  expect(fallback).toContain(routeMarker);
  expect(modulePreloads(fallback)).toContain(localExplore);
  expect(fallback).toContain(
    `<link rel="preload" as="style" href="${localCss}" crossorigin fetchpriority="low">`,
  );
  const pointer = await readMotionFilePointer(store, MOTION_PRODUCT);
  expect(pointer.generation).toBe(4);
  expect(pointer.schema).toBe(2);
  expect(pointer.audit.map((entry) => entry.symbolWarnings)).toEqual([
    [`${MOTION_PRODUCT}@${a.version}: missing-receipt`],
    [`${MOTION_PRODUCT}@${b.version}: map-mismatch`],
    [`${MOTION_PRODUCT}@${a.version}: missing-metadata`],
    undefined,
  ]);
  const status = JSON.parse(
    execFileSync(process.execPath, release("status", "--environment", "local"), {
      encoding: "utf8",
    }),
  );
  expect(status).toEqual(pointer);
  await host(shellDir, "19.2.9");
  const configuration = join(temp.path, "configuration.json");
  await writeJson(configuration, {
    stable: a.version,
    candidate: b.version,
    emergencyFallback: "b4",
    rolloutId: "test-rollout",
    weight: 100,
    kill: true,
    rules: [{ kind: "internal" }],
    hostFingerprint: [],
    approval: null,
  });
  for (const [version, source, id] of [
    [a.version, body.source, debugId],
    [b.version, "b".repeat(40), randomUUID()],
  ] as const) {
    const manifest: SymbolManifest = {
      schema: 1,
      buildId: version,
      sources: { platform: body.source, motion: source },
      release: {
        product: MOTION_PRODUCT,
        digest: version,
        name: `${MOTION_PRODUCT}@${version}`,
        snapshotIds: [],
      },
      files: {
        "App.js": {
          debugId: id,
          jsSha256: digest(payload),
          mapSha256: digest("map"),
          owner: MOTION_PRODUCT,
          url: `${MOTION_RELEASES_PATH}${version}/App.js`,
        },
      },
    };
    await writeJson(join(receiptDir, version + ".json"), {
      schema: 1,
      release: { product: MOTION_PRODUCT, digest: version, source },
      verification: "verified",
      manifest,
      manifestSha256: digest(JSON.stringify(manifest)),
      sentry: "uploaded",
      archiveSha256: digest("archive"),
    });
  }
  const ramp = release(
    "set-pointer",
    "--symbol-receipts-dir",
    receiptDir,
    "--environment",
    "local",
    "--expect-generation",
    String(generation),
    "--pointer",
    configuration,
    "--registry",
    registryFile,
    "--host",
    shellDir,
    "--host",
    rolling,
    "--actor",
    "test",
    "--reason",
    "kill",
    "--approval",
    "test-approval",
  );
  const unsignedRamp = spawnSync(process.execPath, ramp, {
    encoding: "utf8",
    env: { ...fixtureEnv, FIXTURE_ATTESTATION: "missing" },
  });
  expect(unsignedRamp.status).toBe(1);
  expect(unsignedRamp.stderr).toContain("App release provenance verification failed");
  expect((await readMotionFilePointer(store, MOTION_PRODUCT)).generation).toBe(generation);
  execFileSync(process.execPath, ramp, { env: fixtureEnv });
  for (const gateway of [app, other]) {
    expect(await (await gateway.request("/motion/explore")).text()).not.toContain(
      'type="importmap"',
    );
  }
  const updated = await readMotionFilePointer(store, MOTION_PRODUCT);
  expect(updated.generation).toBe(5);
  expect(updated.audit.at(-1)?.symbolWarnings).toEqual([
    `${MOTION_PRODUCT}@${b.version}: release-mismatch`,
  ]);
  expect(pointer.audit.map(({ state }) => state.stable)).toEqual([
    a.version,
    b.version,
    a.version,
    "b4",
  ]);
  expect(await readFile(join(store, "releases", b.version, "files", "App.js"), "utf8")).toBe(
    payload,
  );
}, 15_000);

it("reads and reversibly migrates an existing schema-1 pointer through the CLI", async () => {
  using temp = tempDirectory("od-motion-migrate-");
  const path = join(temp.path, "pointer.json");
  const legacy = {
    schema: 1,
    active: "a".repeat(64),
    audit: [
      {
        from: null,
        to: "a".repeat(64),
        actor: "operator",
        reason: "original",
        at: "2026-12-08T00:00:00.000Z",
      },
    ],
  };
  await writeJson(path, legacy);
  const command = (action: string, ...args: string[]) =>
    execFileSync(
      process.execPath,
      [
        "scripts/releases/motion-release.ts",
        action,
        "--store",
        temp.path,
        "--environment",
        "local",
        ...args,
      ],
      { encoding: "utf8" },
    );
  expect(JSON.parse(command("status"))).toMatchObject({
    schema: 2,
    generation: 1,
    stable: legacy.active,
  });
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(legacy);
  command("migrate", "--expect-generation", "1");
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ schema: 2, generation: 1 });
  command("rollback-migration", "--expect-generation", "1");
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(legacy);
});

it("uses the DynamoDB pointer independently of the legacy file and fails closed without a safe graph", async () => {
  using temp = tempDirectory("od-pointer-document-");
  const shellDir = join(temp.path, "shell");
  const store = join(temp.path, "store");
  await host(shellDir, "19.2.9");
  await mkdir(store);
  await writeFile(join(store, "pointer.json"), "unreadable legacy pointer");
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  const key = { environment: "test", app: MOTION_PRODUCT };
  const { audit: _, ...current } = initialPointer(key);
  const gateway = (motionPointer: CurrentPointerReader) =>
    createGateway({ registry, shellDir, motionStore: store, motionPointer });
  const b4 = await gateway(async () => current).request("/motion/explore");
  expect(b4.status).toBe(200);
  expect(await b4.text()).not.toContain("od-motion-release-mismatch");

  const unsafe = await gateway(async () => {
    throw new Error("DynamoDB unavailable");
  }).request("/motion/explore");
  expect(unsafe.status).toBe(503);
  expect(unsafe.headers.get("Cache-Control")).toBe("no-store");
  expect(await unsafe.text()).not.toContain(MOTION_RELEASE_SCRIPT);

  const unknown = await gateway(async () => ({
    ...current,
    generation: 1,
    stable: "d".repeat(64),
    approval: "test-approval",
  })).request("/motion/explore");
  expect(unknown.status).toBe(503);

  const candidate = await gateway(async () => ({
    ...current,
    generation: 1,
    candidate: "e".repeat(64),
    weight: 100,
    rolloutId: "test",
    approval: "test-approval",
  })).request("/motion/explore");
  expect(candidate.status).toBe(200);
  expect(await candidate.text()).not.toContain("e".repeat(64));
  const unavailable = gateway(async () => {
    throw new Error("DynamoDB unavailable");
  });
  expect((await unavailable.request("/unregistered-shell-route")).status).toBe(503);
  await writeFile(
    join(shellDir, "index.html"),
    "<html><head></head><body>invalid shell</body></html>",
  );
  expect((await gateway(async () => current).request("/motion/explore")).status).toBe(503);
});

it("refreshes installed stable graphs, validates host approval, and retains only known-safe selections", async () => {
  using temp = tempDirectory("od-pointer-refresh-document-");
  const shellDir = join(temp.path, "shell");
  const store = join(temp.path, "store");
  await host(shellDir, "19.2.9");
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  const { version } = await artifact(join(store, "releases"), body);
  const fingerprint = readMotionHost(
    JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")),
  ).fingerprint;
  const { audit: _, ...initial } = initialPointer({ environment: "test", app: MOTION_PRODUCT });
  const stable: CurrentPointer = {
    ...initial,
    generation: 1,
    stable: version,
    candidate: "e".repeat(64),
    rolloutId: "test",
    weight: 100,
    approval: "approved",
    hostFingerprint: [fingerprint],
  };
  const motionPointer = vi
    .fn<CurrentPointerReader>()
    .mockResolvedValueOnce(stable)
    .mockRejectedValueOnce(new Error("read failure"))
    .mockResolvedValueOnce({ ...stable, generation: 2, kill: true })
    .mockRejectedValueOnce(new Error("read failure"))
    .mockResolvedValueOnce({ ...stable, generation: 3, hostFingerprint: ["f".repeat(64)] })
    .mockRejectedValueOnce(new Error("read failure"));
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const app = createGateway({ registry, shellDir, motionStore: store, motionPointer });
    for (now of [0, 2_000]) {
      const response = await app.request("/motion/explore");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(version);
      expect(html).not.toContain("e".repeat(64));
    }
    expect(await (await app.request(`${MOTION_RELEASES_PATH}${version}/App.js`)).text()).toBe(
      payload,
    );
    for (now of [4_000, 6_000]) {
      await vi.waitFor(async () => {
        const response = await app.request("/motion/explore");
        expect(response.status).toBe(200);
        expect(await response.text()).not.toContain(MOTION_RELEASE_SCRIPT);
      });
    }
    for (now of [8_000, 10_000]) {
      await vi.waitFor(async () => {
        const response = await app.request("/motion/explore");
        expect(response.status).toBe(503);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
      });
    }
    expect(motionPointer.mock.calls.length).toBeGreaterThanOrEqual(5);
  } finally {
    clock.mockRestore();
  }
});

it("manages a Design release separately, rejecting cross-app artifacts and unverified fallback", async () => {
  using temp = tempDirectory("od-design-release-");
  const shellDir = join(temp.path, "shell");
  const store = join(temp.path, "design");
  const registryFile = join(temp.path, "registry.json");
  await host(shellDir, "19.2.9");
  await writeJson(registryFile, {
    ...registry,
    products: [...registry.products, { name: "design", serviceUrl: "http://design.example" }],
    appDelivery: ["design"],
  });
  const motion = await artifact(temp.path, body);
  const designBody = { ...body, manifest: { ...body.manifest, name: "design" } };
  const a = await artifact(temp.path, designBody);
  const b = await artifact(temp.path, { ...designBody, source: "b".repeat(40) });
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["scripts/releases/motion-release.ts", ...args, "--app", "design", "--store", store],
      { encoding: "utf8", env: { ...fixtureEnv, FIXTURE_SIGNER: "publish-design-test" } },
    );
  const install = (artifactDir: string) => run("install", "--artifact", artifactDir);
  expect(install(motion.artifactDir).status).toBe(1);
  const gameBody = { ...body, manifest: { ...body.manifest, name: "game" } };
  const game = await artifact(temp.path, gameBody);
  const stagingGameBody = { ...gameBody, environment: "staging", hostFingerprint: "f".repeat(64) };
  const stagingGame = await artifact(temp.path, stagingGameBody);
  const installGame = (artifactDir: string, environment: string, signer: string) =>
    spawnSync(
      process.execPath,
      [
        "scripts/releases/motion-release.ts",
        "install",
        "--artifact",
        artifactDir,
        "--app",
        "game",
        "--environment",
        environment,
        "--store",
        join(temp.path, "game"),
      ],
      { encoding: "utf8", env: { ...fixtureEnv, FIXTURE_SIGNER: signer } },
    );
  const unsignedGame = installGame(game.artifactDir, "test", "ci");
  expect(unsignedGame.status).toBe(1);
  expect(unsignedGame.stderr).toContain("No trusted build workflow");
  expect(installGame(stagingGame.artifactDir, "staging", "publish-staging-release").status).toBe(0);
  const stagingDesignBody = {
    ...designBody,
    environment: "staging",
    hostFingerprint: "f".repeat(64),
  };
  const stagingDesign = await artifact(temp.path, stagingDesignBody);
  const wrongEnvironment = run(
    "install",
    "--artifact",
    stagingDesign.artifactDir,
    "--environment",
    "staging",
  );
  expect(wrongEnvironment.status).toBe(1);
  expect(wrongEnvironment.stderr).toContain("No trusted build workflow");
  expect(install(a.artifactDir).status).toBe(0);
  expect(install(b.artifactDir).status).toBe(0);
  const activate = (generation: number, from: string, to: string, ...extra: string[]) =>
    run(
      "activate",
      "--environment",
      "local",
      "--expect-generation",
      String(generation),
      "--expect",
      from,
      "--to",
      to,
      "--host",
      shellDir,
      "--registry",
      registryFile,
      "--approval",
      "test-approval",
      "--actor",
      "test",
      "--reason",
      "design rollback",
      ...extra,
    );
  expect(activate(0, "b4", b.version).status).toBe(1);
  expect(activate(0, "b4", b.version, "--fallback", a.version).status).toBe(0);
  expect(activate(0, "b4", a.version, "--fallback", a.version).status).toBe(1);
  expect(activate(1, b.version, a.version).status).toBe(0);
  const status = JSON.parse(run("status", "--environment", "local").stdout);
  expect(status).toMatchObject({
    app: "design",
    generation: 2,
    stable: a.version,
    emergencyFallback: a.version,
  });
  expect(await readFile(join(store, "releases", b.version, "files/App.js"), "utf8")).toBe(payload);
}, 15_000);

function fileCurrentReader(store: FilePointerStore): CurrentPointerReader {
  return async () => {
    const { audit: _, ...current } = await store.read();
    return current;
  };
}

it("binds independent App generations across two gateways and retains both Game graphs", async () => {
  using temp = tempDirectory("od-multi-app-release-");
  const shellDir = join(temp.path, "shell");
  const motionStore = join(temp.path, "motion");
  const appStore = join(temp.path, "apps");
  const gameStore = join(appStore, "game");
  await host(shellDir, "19.2.9");
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  const fingerprint = readMotionHost(
    JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")),
  ).fingerprint;
  const motion = await artifact(join(motionStore, "releases"), body);
  const gameBody = { ...body, manifest: { ...body.manifest, name: "game" } };
  const a = await artifact(join(gameStore, "releases"), gameBody);
  const nextPayload = payload + "\nexport const version = 2;";
  const b = await artifact(
    join(gameStore, "releases"),
    {
      ...gameBody,
      source: "b".repeat(40),
      files: { ...gameBody.files, "App.js": digest(nextPayload) },
    },
    nextPayload,
  );
  const motionWriter = new FilePointerStore(motionStore, { environment: "test", app: "motion" });
  const gameWriter = new FilePointerStore(gameStore, { environment: "test", app: "game" });
  const change = {
    actor: "test",
    reason: "fixture release",
    at: new Date().toISOString(),
    source: "release" as const,
  };
  const state = {
    ...readState(await gameWriter.read()),
    stable: b.version,
    emergencyFallback: a.version,
    hostFingerprint: [fingerprint],
    approval: "test",
  };
  await motionWriter.compareAndSwap(
    0,
    { ...state, stable: motion.version, emergencyFallback: "b4" },
    change,
  );
  await gameWriter.compareAndSwap(0, state, change);
  const gateway = (motionPointer = fileCurrentReader(motionWriter)) =>
    createGateway({
      deployment: "test",
      registry: {
        ...registry,
        products: [...registry.products, { name: "game", serviceUrl: "http://game.example" }],
        appDelivery: ["game"],
      },
      shellDir,
      motionStore,
      motionPointer,
      appStore,
      appPointers: new Map([["game", fileCurrentReader(gameWriter)]]),
    });
  const replicas = [gateway(), gateway()];
  const verify = async (generation: number, version: string) => {
    await Promise.all(
      replicas.map(async (replica) => {
        const response = await replica.request("/game/app/");
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html.match(/type="importmap"/g)).toHaveLength(1);
        expect(html).toContain('/route.css">');
        expect(html).toContain(`"@od/game":"/__od/releases/game/${version}/App.js"`);
        expect(html).toContain(`"@od/motion":"${MOTION_RELEASES_PATH}${motion.version}/App.js"`);
        for (const [name, expected, expectedVersion] of [
          ["game", generation, version],
          ["motion", 1, motion.version],
        ] as const) {
          const config = new RegExp(`id="od-${name}-release">([^<]+)</script>`).exec(html)?.[1];
          expect(JSON.parse(config ?? "null")).toMatchObject({
            generation: expected,
            version: expectedVersion,
          });
        }
      }),
    );
  };
  await verify(1, b.version);
  const rollbackStarted = performance.now();
  await gameWriter.compareAndSwap(1, { ...state, stable: a.version }, change);
  await vi.waitFor(() => verify(2, a.version), { timeout: 5000, interval: 50 });
  const rollbackMs = performance.now() - rollbackStarted;
  await gameWriter.compareAndSwap(2, state, change);
  await vi.waitFor(() => verify(3, b.version), { timeout: 5000, interval: 50 });
  const started = performance.now();
  await gameWriter.compareAndSwap(3, { ...state, kill: true }, { ...change, source: "guard" });
  await vi.waitFor(() => verify(4, a.version), { timeout: 5000, interval: 50 });
  const killMs = performance.now() - started;
  expect(killMs).toBeLessThan(5_000);
  console.log(
    JSON.stringify({
      fixture: "local-dual-gateway",
      rollbackMs,
      killMs,
      motionVersion: motion.version,
      gameN: b.version,
      gamePrevious: a.version,
    }),
  );
  expect((await motionWriter.read()).generation).toBe(1);
  for (const replica of replicas) {
    const response = await replica.request(`/__od/releases/game/${b.version}/App.js`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(nextPayload);
    expect((await replica.request(`/__od/releases/game/${motion.version}/App.js`)).status).toBe(
      404,
    );
  }
  const unavailableMotion = gateway(async () => {
    throw new Error("Motion pointer unavailable");
  });
  const gameDocument = await unavailableMotion.request("/game/app/");
  expect(gameDocument.status).toBe(200);
  const gameHtml = await gameDocument.text();
  expect(gameHtml).toContain(`"@od/game":"/__od/releases/game/${a.version}/App.js"`);
  expect(gameHtml).toContain('id="od-motion-release">null</script>');
  expect(gameHtml).not.toContain('"@od/motion"');
  expect((await unavailableMotion.request("/motion/explore")).status).toBe(503);
}, 20_000);

it("does not substitute a packaged Game graph on an unavailable pointer", async () => {
  using temp = tempDirectory("od-game-unavailable-");
  const shellDir = temp.path;
  const options = {
    registry: {
      products: [...registry.products, { name: "game", serviceUrl: "http://game.example" }],
      appDelivery: ["game"],
    },
    shellDir,
    fetch: async () =>
      new Response(null, { status: 301, headers: { location: "/studios/game/old-id" } }),
    appStore: temp.path,
    appPointers: new Map([
      [
        "game",
        async () => {
          throw new Error("pointer unavailable");
        },
      ],
    ]),
  };
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  expect(() =>
    createGateway({
      ...options,
      deployment: "prod",
    }),
  ).toThrow("requires Test");
  const gateway = createGateway({
    ...options,
    deployment: "test",
  });
  const motion = await gateway.request("/motion/explore");
  expect(motion.status).toBe(200);
  expect(await motion.text()).toContain('id="od-game-release">null</script>');
  expect((await gateway.request("/game/app/")).status).toBe(503);
  const bookmark = await gateway.request("/game/old-id", { headers: { Accept: "text/html" } });
  expect(bookmark.status).toBe(301);
  expect(bookmark.headers.get("location")).toBe("/studios/game/old-id");
  await writeJson(join(shellDir, STARTUP_ASSET), {
    game: { loading, preload: ["/assets/Game-AAAAAAAA.js"] },
  });
  const gameFirst = { ...options.registry, products: options.registry.products.toReversed() };
  const explicitHome = createGateway({
    ...options,
    registry: { ...gameFirst, home: "/game/app/" },
    deployment: "test",
  });
  for (const path of ["/", "//"]) {
    expect((await explicitHome.request(path)).status).toBe(503);
  }
  const settings = await explicitHome.request("/?page=settings&section=account");
  expect(settings.status).toBe(200);
  const settingsHtml = await settings.text();
  expect(settingsHtml).not.toContain("Game-AAAAAAAA.js");
  expect(settingsHtml).not.toContain('data-od-startup="game"');
  const implicitHome = createGateway({ ...options, registry: gameFirst, deployment: "test" });
  expect((await implicitHome.request("/")).status).toBe(503);
  await writeJson(join(shellDir, STARTUP_ASSET), {
    game: { loading, preload: ["/assets/Game-AAAAAAAA.js"] },
    motion: { loading, preload: ["/assets/Motion-AAAAAAAA.js"] },
  });
  const motionHome = await implicitHome.request("/");
  expect(motionHome.status).toBe(200);
  const homeHtml = await motionHome.text();
  expect(homeHtml).toContain("Motion-AAAAAAAA.js");
  expect(homeHtml).not.toContain("Game-AAAAAAAA.js");
});

it.each(["test", "staging"])(
  "reads immutable Game graph metadata and only declared files from the %s S3 archive",
  async (deployment) => {
    using temp = tempDirectory("od-app-archive-");
    const shellDir = join(temp.path, "shell");
    await host(shellDir, "19.2.9");
    await writeFile(
      join(shellDir, "index.html"),
      '<head><meta charset="UTF-8"></head><div id="root"></div>',
    );
    const fingerprint = readMotionHost(
      JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")),
    ).fingerprint;
    const gameBody = {
      ...body,
      manifest: { ...body.manifest, name: "game" },
      ...(deployment === "staging" && { environment: "staging", hostFingerprint: fingerprint }),
    };
    const { version, artifactDir } = await artifact(temp.path, gameBody);
    const prefix = `/app-releases/${deployment}/game/` + version + "/";
    const archive = vi.fn<(request: Request, path: string) => Promise<Response>>(
      async (_request, path) => {
        const file = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
        if (file !== "release.json" && file !== "files/App.js")
          return new Response(null, { status: 404 });
        const bytes = await readFile(join(artifactDir, file));
        return new Response(bytes.toString("utf8"), {
          headers: { "Content-Length": String(bytes.byteLength) },
        });
      },
    );
    const { audit: _, ...initial } = initialPointer({
      environment: deployment,
      app: "game",
    });
    const gateway = createGateway({
      deployment,
      registry: {
        products: [
          {
            name: "game",
            serviceUrl: deployment === "staging" ? STAGING_GAME_SERVICE : "http://game.example",
          },
        ],
        appDelivery: ["game"],
      },
      shellDir,
      appArchive: archive,
      appPointers: new Map([
        [
          "game",
          async () => ({
            ...initial,
            generation: 1,
            stable: version,
            emergencyFallback: version,
            approval: "test",
            hostFingerprint: [fingerprint],
          }),
        ],
      ]),
    });
    const document = await gateway.request("/game/app/");
    expect(document.status).toBe(200);
    expect(await document.text()).toContain(`"version":"${version}"`);
    const url = `/__od/releases/game/${version}/App.js`;
    expect(await (await gateway.request(url)).text()).toBe(payload);
    expect(await (await gateway.request(url)).text()).toBe(payload);
    expect((await gateway.request(`/__od/releases/game/${version}/not-declared.js`)).status).toBe(
      404,
    );
    expect((await gateway.request(`/__od/releases/game/${version}/release.json`)).status).toBe(404);
    expect(archive.mock.calls.map(([, path]) => path)).toEqual([
      prefix + "release.json",
      prefix + "files/App.js",
      prefix + "files/App.js",
    ]);
  },
);

it.each(["test", "staging"])(
  "rejects a valid graph from the other metadata scope in %s",
  async (deployment) => {
    using temp = tempDirectory("od-cross-environment-graph-");
    const gameBody = {
      ...body,
      manifest: { ...body.manifest, name: "game" },
      ...(deployment === "test" && { environment: "staging", hostFingerprint: "a".repeat(64) }),
    };
    const graph = await artifact(temp.path, gameBody);
    const bytes = await readFile(join(graph.artifactDir, "release.json"));
    const archive = vi.fn<() => Promise<Response>>(
      async () =>
        new Response(bytes.toString(), { headers: { "Content-Length": String(bytes.byteLength) } }),
    );
    const remote = appArtifactArchive(archive, "game", `app-releases/${deployment}/`);
    await expect(remote.read(graph.version)).rejects.toThrow("metadata unavailable");
    const install = spawnSync(
      process.execPath,
      [
        "scripts/releases/motion-release.ts",
        "install",
        "--app",
        "game",
        "--environment",
        deployment,
        "--artifact",
        graph.artifactDir,
        "--store",
        join(temp.path, "local"),
      ],
      { encoding: "utf8" },
    );
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("does not match staging scope");
  },
);

const rolloutNavigation = (headers?: Record<string, string>) => ({
  headers: { Accept: "text/html", "Sec-Fetch-Dest": "document", ...headers },
});

const expectRolloutBinding = (html: string, version: string) => {
  expect(html).toContain(`"@od/motion":"${MOTION_RELEASES_PATH}${version}/App.js"`);
  expect(html).toContain(`"version":"${version}"`);
  expect(html).toContain(`href="${MOTION_RELEASES_PATH}${version}/app.css"`);
};

it("binds the same consented cohort on two gateways, then rebinds only on navigation or guard refresh", async () => {
  using temp = tempDirectory("od-rollout-document-");
  const shellDir = join(temp.path, "shell");
  const store = join(temp.path, "store");
  await host(shellDir, "19.2.9");
  await writeFile(
    join(shellDir, "index.html"),
    '<head><meta charset="UTF-8"></head><div id="root"></div>',
  );
  const fingerprint = readMotionHost(
    JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")),
  ).fingerprint;
  const stable = await artifact(join(store, "releases"), body);
  const candidate = await artifact(join(store, "releases"), { ...body, source: "c".repeat(40) });
  const writer = new FilePointerStore(store, { environment: "test", app: MOTION_PRODUCT });
  const state = {
    ...readState(await writer.read()),
    stable: stable.version,
    candidate: candidate.version,
    rolloutId: "fixture-rollout",
    weight: 50,
    approval: "fixture",
    hostFingerprint: [fingerprint],
  };
  const audit = {
    actor: "test",
    reason: "rollout",
    source: "release" as const,
    at: new Date().toISOString(),
  };
  await writer.compareAndSwap(0, state, audit);
  let audience: ReleaseAudience | undefined;
  const releaseAudience = vi.fn<() => Promise<ReleaseAudience | undefined>>(async () => audience);
  const gateway = (deployment = "test") =>
    createGateway({
      deployment,
      registry,
      shellDir,
      motionStore: store,
      motionPointer: fileCurrentReader(writer),
      releaseAudience,
    });
  const replicas = [gateway(), gateway()];
  const documents = async (headers?: Record<string, string>) =>
    Promise.all(
      replicas.map(async (replica) => {
        const response = await replica.request("/motion/explore", rolloutNavigation(headers));
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        return response.text();
      }),
    );
  for (const html of await documents({
    Cookie: "__Host-od-consent=forged",
    "X-Account-Id": "fixture-0",
    "CF-IPCountry": "US",
  }))
    expectRolloutBinding(html, stable.version);
  audience = { statisticsConsent: true, subject: { kind: "visitor", id: "fixture-2" } };
  const original = await documents();
  for (const html of original) expectRolloutBinding(html, candidate.version);
  audience = { ...audience, subject: { kind: "account", id: "fixture-2" } };
  for (const html of await documents()) expectRolloutBinding(html, stable.version);
  audience = { ...audience, subject: { kind: "account", id: "fixture-0" } };
  for (const html of await documents()) expectRolloutBinding(html, candidate.version);
  const calls = releaseAudience.mock.calls.length;
  const production = await gateway("prod").request("/motion/explore", rolloutNavigation());
  expectRolloutBinding(await production.text(), stable.version);
  for (const name of ["Sec-GPC", "DNT"]) {
    for (const html of await documents({ [name]: "1" })) expectRolloutBinding(html, stable.version);
  }
  expect(releaseAudience).toHaveBeenCalledTimes(calls);
  releaseAudience.mockRejectedValueOnce(new Error("identity unavailable"));
  expectRolloutBinding(
    await (await replicas[0]!.request("/motion/explore", rolloutNavigation())).text(),
    stable.version,
  );
  releaseAudience.mockReturnValueOnce(new Promise<undefined>(() => {}));
  expectRolloutBinding(
    await (await replicas[0]!.request("/motion/explore", rolloutNavigation())).text(),
    stable.version,
  );
  let consent: ConsentRecord | undefined;
  const config = {
    active: "1",
    lookup: randomBytes(32).toString("base64url"),
    signing: { "1": randomBytes(32).toString("base64url") },
  };
  const verifiedReplicas = Array.from({ length: 2 }, () =>
    createGateway({
      deployment: "test",
      registry,
      shellDir,
      motionStore: store,
      motionPointer: fileCurrentReader(writer),
      statisticsConsent: createStatisticsConsent({
        keys: consentKeys(config),
        store: {
          async read() {
            return consent;
          },
          async compareAndSet(_subject, expected, record) {
            if (consent?.revision !== expected) return false;
            consent = record;
            return true;
          },
        },
        admit: async () => true,
        session: async () => ({ kind: "account", id: "fixture-0" }),
        approvedAccounts: new Set(["fixture-0"]),
        internalAccounts: new Set(),
      }),
    }),
  );
  const document = async (replica: (typeof verifiedReplicas)[number]) =>
    (
      await replica.request(STATISTICS_CONSENT_ORIGIN + "/motion/explore", rolloutNavigation())
    ).text();
  const path = STATISTICS_CONSENT_ORIGIN + STATISTICS_CONSENT_PATH;
  const choiceHeaders = { "Sec-Fetch-Site": "same-origin", Origin: STATISTICS_CONSENT_ORIGIN };
  const choose = async (action: "grant" | "revoke") => {
    const status = await verifiedReplicas[0]!.request(path, { headers: choiceHeaders });
    expect(status.status).toBe(200);
    const value = (await status.json()) as StatisticsConsentStatus;
    const response = await verifiedReplicas[1]!.request(path, {
      method: "POST",
      headers: {
        ...choiceHeaders,
        "x-od-statistics-choice": action,
        "x-od-statistics-revision": value.revision,
      },
    });
    expect(response.status).toBe(204);
  };
  for (const replica of verifiedReplicas)
    expectRolloutBinding(await document(replica), stable.version);
  await choose("grant");
  for (const replica of verifiedReplicas) {
    const html = await document(replica);
    expectRolloutBinding(html, candidate.version);
    expect(html).not.toContain("fixture-0");
  }
  await choose("revoke");
  for (const replica of verifiedReplicas)
    expectRolloutBinding(await document(replica), stable.version);
  await writer.compareAndSwap(1, { ...state, weight: 0 }, { ...audit, source: "guard" });
  await vi.waitFor(
    async () => {
      for (const html of await documents()) expectRolloutBinding(html, stable.version);
    },
    { timeout: 5_000 },
  );
  for (const html of original) expectRolloutBinding(html, candidate.version);
  for (const replica of replicas) {
    expect(
      await (await replica.request(`${MOTION_RELEASES_PATH}${candidate.version}/App.js`)).text(),
    ).toBe(payload);
  }
  await writer.compareAndSwap(
    2,
    { ...state, weight: 0, kill: true },
    { ...audit, source: "guard" },
  );
  await vi.waitFor(
    async () => {
      for (const html of await documents()) expect(html).not.toContain(MOTION_RELEASE_SCRIPT);
    },
    { timeout: 5_000 },
  );
}, 15_000);

function boundGraphVersion(snapshot: ReturnType<Awaited<ReturnType<MotionStartupReader>>>) {
  if (!snapshot) return "b4";
  return "mismatch" in snapshot ? "unavailable" : snapshot.release.version;
}

it.each([
  { app: MOTION_PRODUCT, weight: 100, fallbackKind: "remote", kill: false },
  { app: MOTION_PRODUCT, weight: 100, fallbackKind: "missing", kill: false },
  { app: MOTION_PRODUCT, weight: 0, fallbackKind: "remote", kill: false },
  { app: "game", weight: 100, fallbackKind: "remote", kill: false },
  { app: MOTION_PRODUCT, weight: 0, fallbackKind: "remote", kill: true },
  { app: MOTION_PRODUCT, weight: 0, fallbackKind: "b4", kill: true },
  { app: "game", weight: 0, fallbackKind: "remote", kill: true },
])(
  "enforces the hard lease for $app at weight $weight (fallback $fallbackKind, kill $kill)",
  async ({ app, weight, fallbackKind, kill }) => {
    using temp = tempDirectory("od-rollout-lease-");
    const shellDir = join(temp.path, "shell");
    const store = join(temp.path, "store");
    await host(shellDir, "19.2.9");
    const fingerprint = readMotionHost(
      JSON.parse(await readFile(join(shellDir, SHARED_BUILD_FILE), "utf8")),
    ).fingerprint;
    const metadata = { ...body, manifest: { ...body.manifest, name: app } };
    const stable = await artifact(join(store, "releases"), metadata);
    const candidate = await artifact(join(store, "releases"), {
      ...metadata,
      source: "d".repeat(40),
    });
    const fallback = await artifact(join(store, "releases"), {
      ...metadata,
      source: "e".repeat(40),
    });
    const { audit: _, ...initial } = initialPointer({ environment: "test", app });
    const pointer: CurrentPointer = {
      ...initial,
      generation: 1,
      stable: stable.version,
      candidate: candidate.version,
      emergencyFallback:
        fallbackKind === "remote"
          ? fallback.version
          : fallbackKind === "b4"
            ? "b4"
            : "f".repeat(64),
      rolloutId: "lease",
      weight,
      kill,
      approval: "test",
      hostFingerprint: [fingerprint],
    };
    const pending = Promise.withResolvers<CurrentPointer>();
    const read = vi
      .fn<CurrentPointerReader>()
      .mockResolvedValueOnce(pointer)
      .mockReturnValue(pending.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const prepare = motionStartupReader(store, shellDir, publishRegistry(registry), read, app);
      const audience = async (): Promise<ReleaseAudience> => ({
        statisticsConsent: true,
        subject: { kind: "account", id: pointer.rolloutId! },
      });
      const select = await prepare(audience);
      const active = kill
        ? pointer.emergencyFallback
        : weight === 100
          ? candidate.version
          : stable.version;
      expect(boundGraphVersion(select())).toBe(active);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(boundGraphVersion((await prepare(audience))())).toBe(active);
      await vi.advanceTimersByTimeAsync(3_000);
      const expired = (await prepare(audience))();
      const expected =
        app === MOTION_PRODUCT && (weight > 0 || kill) && fallbackKind !== "missing"
          ? pointer.emergencyFallback
          : "unavailable";
      expect(boundGraphVersion(select())).toBe(expected);
      expect(boundGraphVersion(expired)).toBe(expected);
    } finally {
      pending.reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
  },
);
