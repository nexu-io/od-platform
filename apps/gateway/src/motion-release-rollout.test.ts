import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  MOTION_RELEASE_SCRIPT,
  MOTION_RELEASES_PATH,
  MOTION_PRODUCT,
} from "../../../registry/motion-delivery.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";
import { digest } from "./motion-metadata.ts";
import { createStatisticsConsent, type ConsentRecord } from "./statistics-consent.ts";
import { consentKeys } from "./statistics-consent-keys.ts";
import {
  STATISTICS_CONSENT_PATH,
  STATISTICS_CONSENT_ORIGIN,
  type StatisticsConsentStatus,
} from "../../../registry/statistics-consent.ts";
import * as pointers from "./pointers/refresh.ts";
import { initialPointer, readState, type ReleaseAudience } from "./pointers/model.ts";
import { FilePointerStore } from "./pointers/file.ts";
import {
  registry,
  payload,
  body,
  artifact,
  documentHost,
  fileCurrentReader,
} from "../../../scripts/lib/motion-release-fixture.ts";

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
  const fingerprint = await documentHost(shellDir);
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

it.each(["weight", "rule"])(
  "preserves the request audience for a Game %s canary after replacement validation",
  async (mode) => {
    using temp = tempDirectory("od-game-canary-");
    const fingerprint = await documentHost(temp.path);
    const game = { ...body, manifest: { ...body.manifest, name: "game" } };
    const graph = (source: string) => {
      const metadata = { ...game, source: source.repeat(40) };
      const version = digest(JSON.stringify(metadata));
      const text = JSON.stringify({ ...metadata, version });
      return {
        version,
        response: new Response(text, {
          headers: { "Content-Length": String(Buffer.byteLength(text)) },
        }),
      };
    };
    const stable = graph("a");
    const candidate = graph("b");
    const pointer = {
      ...initialPointer({ environment: "test", app: "game" }),
      generation: 1,
      stable: stable.version,
      emergencyFallback: stable.version,
      hostFingerprint: [fingerprint],
      approval: "test",
      rolloutId: "game-rollout",
    };
    const gate = Promise.withResolvers<Response>();
    const archive = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(stable.response)
      .mockReturnValueOnce(gate.promise);
    const audience = vi.fn<(request: Request) => Promise<ReleaseAudience>>(async (request) => ({
      statisticsConsent: true,
      subject: { kind: "account", id: "fixture" },
      internal: request.headers.get("X-Fixture") === "member",
    }));
    using readers = vi.spyOn(pointers, "refreshingPointer");
    const app = createGateway({
      deployment: "test",
      shellDir: temp.path,
      registry: {
        products: [{ name: "game", serviceUrl: "http://game.example" }],
        appDelivery: ["game"],
      },
      appPointers: new Map([["game", async () => pointer]]),
      appArchive: archive,
      releaseAudience: audience,
    });
    const page = async (headers: Record<string, string>) => {
      const response = await app.request("/studios/game", rolloutNavigation(headers));
      expect(response.status).toBe(200);
      return response.text();
    };
    const member = { "X-Fixture": "member" };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      expect(await page(member)).toContain(stable.version);
      expect(audience).not.toHaveBeenCalled();
      pointer.generation++;
      pointer.candidate = candidate.version;
      if (mode === "weight") pointer.weight = 100;
      else pointer.rules = [{ kind: "internal" }];
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
      using peek = vi.spyOn(readers.mock.results[0]!.value, "peek");
      const waiting = Promise.all([page(member), page({ DNT: "1" })]);
      await vi.waitFor(() => expect(peek).toHaveBeenCalledTimes(2));
      gate.resolve(candidate.response);
      const [included, excluded] = await waiting;
      expect(included).toContain(candidate.version);
      expect(excluded).toContain(stable.version);
      expect(audience).toHaveBeenCalledTimes(1);
      expect(included).toEqual(await page(member));
      expect(excluded).toEqual(await page({ DNT: "1" }));
      expect(audience).toHaveBeenCalledTimes(2);
    } finally {
      gate.resolve(candidate.response);
      vi.useRealTimers();
    }
  },
);
