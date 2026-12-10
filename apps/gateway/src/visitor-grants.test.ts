import { createHmac, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import {
  type Grant,
  type GrantStore,
  VISITOR_CONSENT_PATH,
} from "../../../registry/visitor-consent.ts";
import { createSyntheticVisitorKeys } from "./visitor-grants.ts";
import { registerVisitorConsent } from "./visitor-consent.ts";

const origin = "https://apps-test.powerformer.net";
const day = 86_400_000;
const epoch = (at: number) => 1 + Math.floor(at / (30 * day));
const gate = randomBytes(32).toString("hex");
const keys = { grant: randomBytes(32), visitor: randomBytes(32) };
const keyFor = (purpose: keyof typeof keys, version: number) =>
  createHmac("sha256", keys[purpose]).update(String(version)).digest();

function fixture(at = Date.now()) {
  const rows = new Map<string, Grant>();
  let now = at;
  const store = {
    create: vi.fn<GrantStore["create"]>(async (grant) => {
      if (rows.has(grant.grantHash)) return false;
      rows.set(grant.grantHash, grant);
      return true;
    }),
    read: vi.fn<GrantStore["read"]>(async (hash) => rows.get(hash) ?? null),
    update: vi.fn<GrantStore["update"]>(async (generation, grant) => {
      const prior = rows.get(grant.grantHash);
      if (prior?.generation !== generation) return false;
      rows.set(grant.grantHash, grant);
      return true;
    }),
    revoke: vi.fn<GrantStore["revoke"]>(async (hash, _version, generation, versions) => {
      const prior = rows.get(hash);
      if (
        !prior ||
        prior.generation !== generation ||
        !versions.some(
          (version) =>
            version.hash === prior.visitorHash && version.keyVersion === prior.keyVersion,
        )
      )
        return false;
      return rows.delete(hash);
    }),
  };
  const lookupKey =
    vi.fn<(purpose: keyof typeof keys, version: number) => Uint8Array | undefined>(keyFor);
  const app = new Hono();
  const settings = {
    origin,
    gate,
    shared: { store, keys: lookupKey, cookieSigningKey: randomBytes(32) },
  };
  const readGate = registerVisitorConsent(app, "test", settings, () => now);
  const headers = {
    "X-OD-Synthetic-Consent": gate,
    Origin: origin,
    "Sec-Fetch-Site": "same-origin",
  };
  const send = (action: string, cookie = "") =>
    app.request(origin + VISITOR_CONSENT_PATH, {
      method: "POST",
      headers: { ...headers, "X-OD-Consent-Action": action, Cookie: cookie },
    });
  const check = (cookie: string, extra: Record<string, string> = {}, eligible = true) =>
    readGate(
      new Request(origin + "/motion/explore", {
        headers: { ...headers, Cookie: cookie, ...extra },
      }),
      now,
      eligible,
    );
  return {
    settings,
    store,
    rows,
    send,
    check,
    lookupKey,
    setTime: (value: number) => {
      now = value;
    },
  };
}

function cookies(response: Response) {
  return response.headers.getSetCookie().map((item) => item.split(";", 1)[0] ?? "");
}

function expectedHash(purpose: keyof typeof keys, version: number, payload: string) {
  return createHmac("sha256", keyFor(purpose, version))
    .update(
      JSON.stringify([
        "od-traffic-v1",
        "test",
        purpose,
        version,
        "apps-test.powerformer.net",
        payload,
      ]),
    )
    .digest("hex");
}

it("distinguishes a trusted synthetic denominator from an authorized grant without reading missing or invalid preferences", async () => {
  const f = fixture();
  expect(await f.check("", {}, false)).toEqual({ trustedSynthetic: false });
  expect(await f.check("", { "X-OD-Synthetic-Consent": "" })).toEqual({ trustedSynthetic: false });
  for (const extra of [
    {},
    { "Sec-Fetch-Site": "" },
    { Origin: "https://unrelated.example" },
    { DNT: "1" },
  ])
    expect(await f.check("__Host-od-vid=untrusted", extra)).toEqual({
      trustedSynthetic: true,
      grant: null,
    });
  expect(f.store.read).not.toHaveBeenCalled();
  expect(f.store.create).not.toHaveBeenCalled();
});

it("never resolves a visitor grant on a request carrying Authorization", async () => {
  const f = fixture();
  const saved = cookies(await f.send("accept")).join("; ");
  expect(await f.check(saved)).toMatchObject({ trustedSynthetic: true, grant: { generation: 1 } });
  f.store.read.mockClear();
  f.store.update.mockClear();
  f.lookupKey.mockClear();
  for (const authorization of ["Bearer synthetic-only", ""])
    expect(await f.check(saved, { Authorization: authorization })).toEqual({
      trustedSynthetic: true,
      grant: null,
    });
  expect(f.store.read).not.toHaveBeenCalled();
  expect(f.store.update).not.toHaveBeenCalled();
  expect(f.lookupKey).not.toHaveBeenCalled();
});

it("creates canonical purpose-separated hashes only after explicit visitor choice, with fixed/idle expiry", async () => {
  const at = Date.UTC(2026, 11, 10);
  const f = fixture(at);
  expect((await f.send("link")).headers.getSetCookie()).toHaveLength(0);
  const accepted = await f.send("accept");
  expect(accepted.status).toBe(200);
  const pairs = cookies(accepted);
  const raw = pairs.find((item) => item.startsWith("__Host-od-vid="))?.split("=")[1] ?? "";
  const payload = raw.slice(0, raw.lastIndexOf("."));
  const [grant] = f.store.create.mock.calls[0] ?? [];
  expect(
    Boolean(
      grant &&
      grant.grantHash === expectedHash("grant", epoch(at), payload) &&
      grant.visitorHash === expectedHash("visitor", epoch(at), payload) &&
      grant.grantHash !== grant.visitorHash,
    ),
  ).toBe(true);
  expect(grant).toMatchObject({
    grantKeyVersion: epoch(at),
    keyVersion: epoch(at),
    generation: 1,
    issuedAtMs: at,
    absoluteExpiresAtMs: at + 30 * day,
    expiresAtMs: at + 7 * day,
    accountLinkAllowed: false,
  });
  expect(JSON.stringify(f.store.create.mock.calls).includes(raw)).toBe(false);
  f.setTime(at + day);
  const resolved = await f.check(pairs.join("; "));
  expect(resolved).toMatchObject({
    trustedSynthetic: true,
    grant: {
      generation: 1,
      absoluteExpiresAtMs: at + 30 * day,
      expiresAtMs: at + 8 * day,
      accountLinkAllowed: false,
    },
  });
  expect(f.store.update.mock.calls[0]?.[0]).toBe(1);
  expect(f.store.create).toHaveBeenCalledTimes(1);
});

it("requires the second explicit opt-in, rejects stale choice generations, and rotates unlink without extending original expiry", async () => {
  const at = Date.UTC(2026, 11, 10);
  const f = fixture(at);
  const original = cookies(await f.send("accept"));
  const vid = original.find((pair) => pair.startsWith("__Host-od-vid=")) ?? "";
  f.setTime(at + day);
  const linked = await f.send("link", original.join("; "));
  expect(linked.status).toBe(200);
  expect(cookies(linked)).toHaveLength(1);
  expect(linked.headers.getSetCookie()[0]).toContain("Max-Age=2505600;");
  const newState = [...cookies(linked), vid].join("; ");
  expect(await f.check(original.join("; "))).toEqual({ trustedSynthetic: true, grant: null });
  expect(await f.check(newState)).toMatchObject({
    trustedSynthetic: true,
    grant: {
      generation: 2,
      accountLinkAllowed: true,
      absoluteExpiresAtMs: at + 30 * day,
    },
  });
  const unlinked = await f.send("unlink", newState);
  expect(unlinked.status).toBe(200);
  const rotated = cookies(unlinked);
  expect(rotated.some((pair) => pair.startsWith("__Host-od-vid=") && pair !== vid)).toBe(true);
  expect(
    unlinked.headers.getSetCookie().every((cookie) => cookie.includes("Max-Age=2505600;")),
  ).toBe(true);
  expect(f.store.revoke).toHaveBeenCalledTimes(1);
  expect(await f.check(newState)).toEqual({ trustedSynthetic: true, grant: null });
  expect(await f.check(rotated.join("; "))).toMatchObject({
    trustedSynthetic: true,
    grant: {
      generation: 1,
      accountLinkAllowed: false,
      absoluteExpiresAtMs: at + 30 * day,
    },
  });
});

it("changes only analysis epoch across boundary and denies on missing retained key until successful revoke", async () => {
  const at = 700 * 30 * day - 1000;
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  const first = await f.check(saved);
  expect(first.trustedSynthetic && first.grant?.keyVersion).toBe(epoch(at));
  f.setTime(at + 2000);
  const next = await f.check(saved);
  expect(next.trustedSynthetic && next.grant?.keyVersion).toBe(epoch(at + 2000));
  expect(
    first.trustedSynthetic &&
      next.trustedSynthetic &&
      first.grant?.grantHash === next.grant?.grantHash &&
      first.grant?.visitorHash !== next.grant?.visitorHash,
  ).toBe(true);
  f.lookupKey.mockImplementation((purpose, version) =>
    purpose === "visitor" && version === epoch(at) ? undefined : keyFor(purpose, version),
  );
  const denied = await f.send("withdraw", saved);
  expect(denied.status).toBe(503);
  expect(denied.headers.getSetCookie()).toHaveLength(0);
  expect(f.store.revoke).not.toHaveBeenCalled();
  f.lookupKey.mockImplementation(keyFor);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  const revoked = await f.send("withdraw", saved);
  expect(revoked.status).toBe(200);
  expect(f.store.revoke.mock.calls[0]?.[3].map((version) => version.keyVersion)).toEqual([
    epoch(at),
    epoch(at + 2000),
  ]);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
});

it("fails closed with missing, rejected or timed out joint store without falling back to local grants", async () => {
  const f = fixture();
  f.store.create.mockResolvedValueOnce(false);
  const refused = await f.send("accept");
  expect(refused.status).toBe(503);
  expect(refused.headers.getSetCookie()).toHaveLength(0);
  const saved = cookies(await f.send("accept")).join("; ");
  f.store.read.mockRejectedValueOnce(new Error("synthetic unavailable"));
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  f.store.update.mockResolvedValueOnce(false);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  f.store.read.mockImplementationOnce(() => new Promise(() => {}));
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  expect(f.store.read.mock.calls.at(-1)?.[2].aborted).toBe(true);
  f.store.revoke.mockResolvedValueOnce(false);
  expect((await f.send("withdraw", saved)).status).toBe(503);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  expect((await f.send("withdraw", saved)).status).toBe(200);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
});

it("distinguishes an unconsented link from an unavailable link mutation", async () => {
  const f = fixture();
  expect((await f.send("link")).status).toBe(200);
  const saved = cookies(await f.send("accept")).join("; ");
  f.store.read.mockResolvedValueOnce(null);
  expect((await f.send("link", saved)).status).toBe(200);
  f.store.read.mockRejectedValueOnce(new Error("synthetic unavailable"));
  const unavailable = await f.send("link", saved);
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.getSetCookie()).toHaveLength(0);
  expect(await unavailable.json()).toEqual({ state: "unknown" });
  f.store.update.mockResolvedValueOnce(false);
  const conflict = await f.send("link", saved);
  expect(conflict.status).toBe(503);
  expect(conflict.headers.getSetCookie()).toHaveLength(0);
  expect((await f.send("link", saved)).status).toBe(200);
});

it("validates the shared runtime grant and drops unexpected adapter fields", async () => {
  const f = fixture();
  const saved = cookies(await f.send("accept")).join("; ");
  const current = [...f.rows.values()][0];
  if (!current) throw new Error("missing fixture grant");
  f.store.read.mockResolvedValueOnce({ ...current, expiresAtMs: Number.NaN });
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  const extra = { ...current, internal: "SYNTHETIC_UNEXPECTED_FIELD" };
  f.store.read.mockResolvedValueOnce(extra);
  const result = await f.check(saved);
  expect(result.trustedSynthetic && !!result.grant).toBe(true);
  expect(JSON.stringify(result).includes("SYNTHETIC_UNEXPECTED_FIELD")).toBe(false);
});

it("does not expose a trusted completion gate in standalone mode or outside fixed Test", async () => {
  const request = new Request(origin + "/motion/explore", {
    headers: { "X-OD-Synthetic-Consent": gate, "Sec-Fetch-Site": "same-origin" },
  });
  const standalone = registerVisitorConsent(new Hono(), "test", { origin, gate });
  expect(await standalone(request, Date.now(), true)).toEqual({ trustedSynthetic: false });
  const f = fixture();
  const outside = registerVisitorConsent(new Hono(), "prod", {
    origin,
    gate,
    shared: { store: f.store, keys: keyFor, cookieSigningKey: randomBytes(32) },
  });
  expect(await outside(request, Date.now(), true)).toEqual({ trustedSynthetic: false });
  expect(f.store.read).not.toHaveBeenCalled();
});

it("does not accept a missing or reused purpose key", async () => {
  const f = fixture();
  f.lookupKey.mockImplementation(() => undefined);
  const missing = await f.send("accept");
  expect(missing.status).toBe(503);
  expect(missing.headers.getSetCookie()).toHaveLength(0);
  const same = randomBytes(32);
  f.lookupKey.mockImplementation(() => same);
  const reused = await f.send("accept");
  expect(reused.status).toBe(503);
  expect(reused.headers.getSetCookie()).toHaveLength(0);
  expect(f.store.create).not.toHaveBeenCalled();
});

it("never upgrades an older grant when its stored analysis key and hash are missing", async () => {
  const at = 700 * 30 * day - 1000;
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  const current = [...f.rows.values()][0];
  if (!current) throw new Error("missing fixture grant");
  f.setTime(at + 2000);
  f.lookupKey.mockImplementation((purpose, version) =>
    purpose === "visitor" && version === epoch(at) ? undefined : keyFor(purpose, version),
  );
  f.store.read.mockResolvedValueOnce({ ...current, visitorHash: undefined } as unknown as Grant);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  expect(f.store.update).not.toHaveBeenCalled();
});

it("revokes only surviving fact epochs plus the current grant generation", async () => {
  const at = 700 * 30 * day - day;
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  f.setTime(at + 2 * day);
  expect(await f.check(saved)).toMatchObject({
    trustedSynthetic: true,
    grant: { keyVersion: epoch(at + 2 * day) },
  });
  f.setTime(at + 8 * day);
  f.lookupKey.mockImplementation((purpose, version) =>
    purpose === "visitor" && version === epoch(at) ? undefined : keyFor(purpose, version),
  );
  const revoked = await f.send("withdraw", saved);
  expect(revoked.status).toBe(200);
  expect(f.store.revoke.mock.calls[0]?.[3].map((version) => version.keyVersion)).toEqual([
    epoch(at + 8 * day),
  ]);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
});

it("constructs versioned keys only in explicitly configured fixed Test and does not recreate retired epochs", () => {
  const at = 700 * 30 * day - 1000;
  let now = at;
  expect(createSyntheticVisitorKeys("prod", { origin, gate }, () => now)).toBeUndefined();
  expect(createSyntheticVisitorKeys("local", { origin, gate }, () => now)).toBeUndefined();
  expect(
    createSyntheticVisitorKeys("test", { origin: "https://preview.example", gate }, () => now),
  ).toBeUndefined();
  expect(createSyntheticVisitorKeys("test", { origin, gate: "" }, () => now)).toBeUndefined();
  const material = createSyntheticVisitorKeys("test", { origin, gate }, () => now);
  if (!material) throw new Error("missing synthetic keys");
  const provider = material.keys;
  const v = epoch(at);
  const grant = provider("grant", v);
  const visitor = provider("visitor", v);
  expect(Boolean(grant && visitor && !Buffer.from(grant).equals(Buffer.from(visitor)))).toBe(true);
  expect(Boolean(grant && !Buffer.from(grant).equals(Buffer.from(material.cookieSigningKey)))).toBe(
    true,
  );
  expect(provider("visitor", v - 1)).toBeUndefined();
  now = at + 2000;
  const next = provider("visitor", v + 1);
  expect(Boolean(next && visitor && !Buffer.from(next).equals(Buffer.from(visitor)))).toBe(true);
  expect(provider("visitor", v)).toBe(visitor);
  now = at + 7 * day + 1000;
  expect(provider("visitor", v)).toBeUndefined();
  expect(provider("grant", v)).toBe(grant);
  now = at + 30 * day + 1000;
  expect(provider("grant", v)).toBeUndefined();
});

it("cleans confirmed absent or expired grants idempotently but never acknowledges an unavailable read", async () => {
  const at = Date.UTC(2026, 11, 10);
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  f.store.read.mockRejectedValueOnce(new Error("synthetic unavailable"));
  const unavailable = await f.send("withdraw", saved);
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.getSetCookie()).toHaveLength(0);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  expect((await f.send("withdraw", saved)).status).toBe(200);
  const repeated = await f.send("withdraw", saved);
  expect(repeated.status).toBe(200);
  expect(repeated.headers.getSetCookie()).toHaveLength(2);
  expect(f.store.revoke).toHaveBeenCalledTimes(1);
  const fresh = await f.send("accept", saved);
  expect(fresh.status).toBe(200);
  const freshCookie = cookies(fresh).join("; ");
  expect(freshCookie !== saved).toBe(true);
  f.setTime(at + 7 * day + 1);
  expect((await f.send("accept", freshCookie)).status).toBe(200);
  expect(f.store.revoke).toHaveBeenCalledTimes(1);
});

it("uses the shared signing key across gateway instances and refuses to acknowledge an unverified old cookie", async () => {
  const at = Date.UTC(2026, 11, 10);
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  const other = new Hono();
  registerVisitorConsent(
    other,
    "test",
    {
      ...f.settings,
      shared: {
        ...f.settings.shared,
        cookieSigningKey: randomBytes(32),
      },
    },
    () => at,
  );
  const request = {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "X-OD-Synthetic-Consent": gate,
      "X-OD-Consent-Action": "withdraw",
      Cookie: saved,
    },
  };
  const rejected = await other.request(origin + VISITOR_CONSENT_PATH, request);
  expect(rejected.status).toBe(503);
  expect(rejected.headers.getSetCookie()).toHaveLength(0);
  expect(f.store.revoke).not.toHaveBeenCalled();
  const same = new Hono();
  registerVisitorConsent(same, "test", f.settings, () => at);
  const revoked = await same.request(origin + VISITOR_CONSENT_PATH, request);
  expect(revoked.status).toBe(200);
  expect(f.store.revoke).toHaveBeenCalledTimes(1);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
});

it("denies short or reused shared signing keys", async () => {
  const f = fixture();
  const app = new Hono();
  registerVisitorConsent(app, "test", {
    ...f.settings,
    shared: {
      ...f.settings.shared,
      cookieSigningKey: randomBytes(16),
    },
  });
  const response = await app.request(origin + VISITOR_CONSENT_PATH, {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "X-OD-Synthetic-Consent": gate,
      "X-OD-Consent-Action": "accept",
    },
  });
  expect(response.status).toBe(503);
  expect(response.headers.getSetCookie()).toHaveLength(0);
  f.lookupKey.mockImplementation(() => f.settings.shared.cookieSigningKey);
  expect((await f.send("accept")).status).toBe(503);
  expect(f.store.create).not.toHaveBeenCalled();
});

it("bounds the unresolved-revocation global deny instead of permanently locking the process", async () => {
  const at = Date.UTC(2026, 11, 10);
  const f = fixture(at);
  const saved = cookies(await f.send("accept")).join("; ");
  f.lookupKey.mockImplementation((purpose, version) =>
    purpose === "grant" ? undefined : keyFor(purpose, version),
  );
  expect((await f.send("withdraw", saved)).status).toBe(503);
  f.lookupKey.mockImplementation(keyFor);
  expect(await f.check(saved)).toEqual({ trustedSynthetic: true, grant: null });
  expect((await f.send("accept")).status).toBe(503);
  f.setTime(at + 7 * day + 1);
  expect((await f.send("accept")).status).toBe(200);
});
