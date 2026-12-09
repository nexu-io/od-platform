import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "../app.ts";
import { digest } from "../motion-metadata.ts";
import { accessVerifier } from "./access.ts";
import { createPreviewService, type PreviewServiceOptions } from "./service.ts";
import { filePreviewStore } from "./store.ts";

const domain = "powerformer.net";
const issuer = "https://fixture.cloudflareaccess.com";
const controlOrigin = `https://od-pr-control.${domain}/__od/preview`;
const repo = "owner/product";
const sources = [{ repo, app: "alpha", workflowId: 77, hostLabel: "product" }];
const first = "a".repeat(40);
const second = "b".repeat(40);
const sourceSha = "c".repeat(40);
const controlToken = randomBytes(32).toString("hex");
const signing = generateKeyPairSync("ed25519");
const accessSigning = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...accessSigning.publicKey.export({ format: "jwk" }),
  kid: "access",
  use: "sig",
  alg: "RS256",
};
let root: string;
let now: number;
let service: ReturnType<typeof createPreviewService>;
let peer: ReturnType<typeof createPreviewService>;
let options: PreviewServiceOptions;

function host(pr: number) {
  return `od-pr-product-${pr}.${domain}`;
}
function audience(pr: number) {
  return digest(`access-${pr}`);
}
function receipt(pr: number, sha = first, content = `preview ${pr} ${sha}`, overrides = {}) {
  const files = { "index.html": digest(content), "assets/app.js": digest("export {}") };
  const claims = {
    environment: "test",
    repo,
    app: "alpha",
    pr,
    sha,
    run: 12,
    workflowId: 77,
    artifact: 13,
    artifactHash: digest("artifact"),
    sourceSha,
    host: host(pr),
    accessAudience: audience(pr),
    accessAppId: `00000000-0000-0000-0000-${String(pr).padStart(12, "0")}`,
    accessPolicyHash: digest("policy"),
    testBaseDigest: digest("stable"),
    issuedAt: now,
    expiresAt: now + 10_000,
    graphHash: digest(
      JSON.stringify(Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1))),
    ),
    files,
    ...overrides,
  };
  const payload = JSON.stringify(claims);
  return {
    repo,
    pr,
    sha,
    receipt: {
      payload,
      signature: sign(null, Buffer.from(payload), signing.privateKey).toString("base64"),
    },
    files: {
      "index.html": Buffer.from(content).toString("base64"),
      "assets/app.js": Buffer.from("export {}").toString("base64"),
    },
  };
}

function accessToken(pr: number, changes = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "access" })).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      iss: issuer,
      type: "app",
      aud: [audience(pr)],
      exp: now / 1000 + 120,
      iat: now / 1000 - 1,
      sub: "qa-fixture",
      email: "qa@example.test",
      ...changes,
    }),
  ).toString("base64url");
  const body = `${header}.${claims}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), accessSigning.privateKey).toString("base64url")}`;
}

function control(action: string, value: unknown, token = controlToken) {
  return new Request(`${controlOrigin}/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}

function asset(pr: number, sha = first, token = accessToken(pr), path = "index.html") {
  return new Request(`https://${host(pr)}/__od/preview/${sha}/${path}`, {
    headers: { "cf-access-jwt-assertion": token },
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "preview-service-"));
  now = Date.now();
  const access = accessVerifier(
    issuer,
    async () => Response.json({ keys: [jwk] }),
    () => now,
  );
  options = {
    environment: "test" as const,
    domain,
    sources,
    publicKey: signing.publicKey.export({ type: "spki", format: "pem" }).toString(),
    controlToken,
    reservedAudiences: [digest("stable-audience")],
    access,
    clock: () => now,
    store: filePreviewStore(root),
  };
  service = createPreviewService(options);
  peer = createPreviewService({ ...options, store: filePreviewStore(root) });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("isolated preview lifecycle", () => {
  it("publishes two distinct concurrent PRs across replicas without modifying stable data", async () => {
    const [a, b] = await Promise.all([
      service(control("publish", receipt(1))),
      peer(control("publish", receipt(2))),
    ]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const firstResult: unknown = await a.json();
    expect(firstResult).toMatchObject({
      status: "active",
      url: asset(1).url,
      expiresAt: now + 10_000,
      audit: { pr: 1, sha: first, run: 12 },
    });
    const result = await peer(asset(1));
    expect(await result.text()).toContain("preview 1");
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("content-security-policy")).toContain("worker-src 'none'");
    expect(await (await service(asset(2))).text()).toContain("preview 2");
    expect((await peer(asset(2, first, accessToken(1)))).status).toBe(403);
    now += 100;
    const retry = await peer(control("publish", receipt(1)));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstResult);
    const gateway = createGateway({
      registry: { products: [] },
      deployment: "test",
      prFrontendPreview: service,
    });
    expect((await gateway.request("https://apps-test.powerformer.net/__od/registry")).status).toBe(
      200,
    );
    expect(
      (await gateway.request("https://apps-test.powerformer.net/__od/preview/anything")).status,
    ).toBe(404);
    expect((await gateway.request(asset(1))).status).toBe(200);
  });

  it("revokes an old SHA, rejects stale writes and deletes retired graphs", async () => {
    expect((await service(control("publish", receipt(1)))).status).toBe(201);
    expect((await filePreviewStore(root).keys(`graphs/${host(1)}/${first}/`)).length).toBe(2);
    const read = options.store.read;
    const spy = vi.spyOn(options.store, "read").mockImplementation(async (key) => {
      if (key.startsWith("graphs/"))
        await options.store.write(`revocations/${host(1)}/${first}`, Buffer.from("closed"));
      return read(key);
    });
    expect((await service(asset(1))).status).toBe(404);
    spy.mockRestore();
    expect((await peer(control("publish", receipt(1)))).status).toBe(409);
    expect((await service(control("publish", receipt(1, second)))).status).toBe(201);
    expect((await service(control("revoke", { repo, pr: 1, sha: first }))).status).toBe(404);
    expect((await peer(asset(1, second))).status).toBe(200);
    await peer.sweep();
    expect(await filePreviewStore(root).keys(`graphs/${host(1)}/${first}/`)).toEqual([]);
    expect((await service(control("publish", receipt(1)))).status).toBe(409);
  });

  it("clears closed and expired PR graphs automatically and never resurrects same SHA", async () => {
    await service(control("publish", receipt(1)));
    await peer(control("publish", receipt(2)));
    await options.store.write(`revocations/${host(1)}/${first}`, Buffer.from("closed"));
    await peer.sweep();
    expect((await service(asset(1))).status).toBe(404);
    expect((await service(asset(2))).status).toBe(200);
    now += 10_001;
    await service.sweep();
    expect((await peer(asset(2))).status).toBe(404);
    const status = await peer(control("status", { repo, pr: 2, sha: first }));
    expect(await status.json()).toMatchObject({ status: "revoked" });
    expect((await peer(control("publish", receipt(2)))).status).toBe(409);
    expect(await filePreviewStore(root).keys(`graphs/${host(2)}/${first}/`)).toEqual([]);
  });

  it("keeps explicit revoke scoped to one PR and idempotent", async () => {
    await service(control("publish", receipt(1)));
    await service(control("publish", receipt(2)));
    for (let index = 0; index < 2; index += 1) {
      expect(
        await (await peer(control("revoke", { repo, pr: 1, sha: first }))).json(),
      ).toMatchObject({ status: "revoked" });
    }
    expect((await service(asset(1))).status).toBe(404);
    expect((await service(asset(2))).status).toBe(200);
  });
});

describe("preview trust boundary", () => {
  it("rejects unsigned, mismatched and untrusted artifacts without mapping", async () => {
    const original = receipt(1);
    expect((await service(control("publish", original, "invalid"))).status).toBe(403);
    const tampered = {
      ...original,
      receipt: { ...original.receipt, payload: original.receipt.payload.replace(host(1), host(2)) },
    };
    expect((await service(control("publish", tampered))).ok).toBe(false);
    expect(
      (
        await service(
          control("publish", {
            ...original,
            files: { ...original.files, "index.html": "dGFtcGVy" },
          }),
        )
      ).ok,
    ).toBe(false);
    expect(
      (await service(control("publish", receipt(1, first, "preview", { environment: "gr-a" })))).ok,
    ).toBe(false);
    expect(
      (await service(control("publish", receipt(1, first, "preview", { workflowId: 78 })))).ok,
    ).toBe(false);
    const write = options.store.write;
    const spy = vi
      .spyOn(options.store, "write")
      .mockImplementation(async (key, bytes, revision) => {
        if (key.startsWith("graphs/"))
          await write(`revocations/${host(2)}/${first}`, Buffer.from("closed"));
        return write(key, bytes, revision);
      });
    expect((await service(control("publish", receipt(2)))).status).toBe(409);
    spy.mockRestore();
    expect((await service(control("publish", original))).status).toBe(201);
    expect((await service(control("publish", receipt(1, first, "another graph")))).status).toBe(
      409,
    );
  });

  it("rejects a shared or reserved Access audience even with a trusted signature", async () => {
    expect((await service(control("publish", receipt(1)))).status).toBe(201);
    expect(
      (
        await service(
          control(
            "publish",
            receipt(2, first, "different preview", { accessAudience: audience(1) }),
          ),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await service(
          control(
            "publish",
            receipt(2, first, "different preview", { accessAudience: digest("stable-audience") }),
          ),
        )
      ).status,
    ).toBe(403);
    expect((await peer(asset(2))).status).toBe(404);
  });

  it("fails closed for existing records when a formerly omitted audience becomes reserved", async () => {
    expect((await service(control("publish", receipt(1)))).status).toBe(201);
    expect((await peer(asset(1))).status).toBe(200);
    const rotated = createPreviewService({
      ...options,
      reservedAudiences: [...options.reservedAudiences, audience(1)],
    });
    expect((await rotated(asset(1))).status).toBe(403);
    const status = await rotated(control("status", { repo, pr: 1, sha: first }));
    expect(await status.json()).toMatchObject({ status: "revoked" });
    await rotated.sweep();
    expect(await filePreviewStore(root).keys(`graphs/${host(1)}/${first}/`)).toEqual([]);
  });

  it("checks signed Access claims on every file and refuses worker scripts", async () => {
    await service(control("publish", receipt(1)));
    for (const token of [
      "",
      accessToken(2),
      accessToken(1, { iss: "https://other.cloudflareaccess.com" }),
      accessToken(1, { exp: now / 1000 - 1 }),
      accessToken(1, { aud: [audience(1), audience(2)] }),
      accessToken(1, { email: "" }),
      accessToken(1, { type: "org" }),
    ]) {
      expect((await service(asset(1, first, token, "assets/app.js"))).status).toBe(403);
    }
    const valid = asset(1, first, accessToken(1), "assets/app.js");
    expect((await service(valid)).status).toBe(200);
    valid.headers.set("Service-Worker", "script");
    expect((await service(valid)).status).toBe(404);
    const read = options.store.read;
    vi.spyOn(options.store, "read").mockImplementation(async (key) => {
      if (key.startsWith("revocations/")) throw new Error("store unavailable");
      return read(key);
    });
    expect((await service(asset(1))).status).toBe(503);
    expect((await service(control("publish", receipt(2)))).status).toBe(503);
    await service.sweep();
    expect((await peer(asset(1))).status).toBe(200);
  });

  it.each(["prod", "production", "staging", "", "TEST"])(
    "never invokes frontend preview in %j",
    async (deployment) => {
      const handler = vi.fn<(request: Request) => Promise<Response>>(service);
      const gateway = createGateway({
        registry: { products: [] },
        deployment,
        prFrontendPreview: handler,
      });
      for (const request of [
        asset(1),
        control("publish", receipt(1)),
        new Request(`https://${host(1)}/`),
        new Request(`https://${host(1)}/healthz`),
      ])
        expect((await gateway.request(request)).status).toBe(404);
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each(["test", "gr-a"])(
    "denies desktop user agent and non-preview paths in %s",
    async (deployment) => {
      await service(control("publish", receipt(1)));
      const handler = vi.fn<(request: Request) => Promise<Response>>(service);
      const gateway = createGateway({
        registry: { products: [] },
        deployment,
        prFrontendPreview: handler,
      });
      const desktop = asset(1);
      desktop.headers.set("User-Agent", "OpenDesign Electron/42");
      expect((await gateway.request(desktop)).status).toBe(404);
      expect((await gateway.request(`https://${host(1)}/`)).status).toBe(404);
      expect(handler).not.toHaveBeenCalled();
      expect((await gateway.request(asset(1))).status).toBe(200);
    },
  );
});
