import { createHmac, randomBytes } from "node:crypto";
import {
  IDENTITY_EPOCH_MS,
  VISITOR_CONSENT_TEST_ORIGIN,
  identityHashInput,
  identityKeyVersion as epoch,
  type Grant,
  type GrantStore,
  type KeyVersion,
} from "../../../registry/visitor-consent.ts";

export const COOKIE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
type Purpose = "grant" | "visitor";
type Keys = (purpose: Purpose, version: KeyVersion) => Uint8Array | undefined;
export type SharedGrantSettings = {
  store: GrantStore;
  keys: Keys;
  cookieSigningKey: Uint8Array;
};

function memoryStore(clock: () => number): GrantStore {
  const grants = new Map<string, { grant: Grant; timer: NodeJS.Timeout }>();
  function remove(key: string) {
    const entry = grants.get(key);
    if (entry) clearTimeout(entry.timer);
    grants.delete(key);
  }
  function save(grant: Grant) {
    remove(grant.grantHash);
    const timer = setTimeout(
      () => remove(grant.grantHash),
      Math.max(0, grant.expiresAtMs - clock()),
    ).unref();
    grants.set(grant.grantHash, { grant, timer });
    return true;
  }
  function lookup(key: string) {
    const current = grants.get(key)?.grant;
    return current && current.expiresAtMs > clock() ? current : null;
  }
  return {
    create(grant) {
      return Promise.resolve(grants.size < 1000 && !grants.has(grant.grantHash) && save(grant));
    },
    read(key) {
      return Promise.resolve(lookup(key));
    },
    update(generation, grant) {
      const prior = lookup(grant.grantHash);
      return Promise.resolve(
        !!prior &&
          prior.generation === generation &&
          grant.generation ===
            generation + Number(prior.accountLinkAllowed !== grant.accountLinkAllowed) &&
          prior.issuedAtMs === grant.issuedAtMs &&
          prior.absoluteExpiresAtMs === grant.absoluteExpiresAtMs &&
          prior.keyVersion <= grant.keyVersion &&
          prior.expiresAtMs <= grant.expiresAtMs &&
          save(grant),
      );
    },
    revoke(key, _version, generation, versions) {
      const prior = lookup(key);
      if (
        !prior ||
        prior.generation !== generation ||
        !versions.some(
          (item) => item.hash === prior.visitorHash && item.keyVersion === prior.keyVersion,
        )
      )
        return Promise.resolve(false);
      remove(key);
      return Promise.resolve(true);
    },
  };
}

function epochKeys(clock: () => number): Keys {
  type Entry = { key: Buffer; expires: number; timer?: NodeJS.Timeout };
  const entries = new Map<string, Entry>();
  function discard(id: string, entry: Entry) {
    clearTimeout(entry.timer);
    entry.key.fill(0);
    entries.delete(id);
  }
  function schedule(id: string, entry: Entry) {
    entry.timer = setTimeout(
      () => {
        if (clock() >= entry.expires) discard(id, entry);
        else schedule(id, entry);
      },
      Math.max(0, Math.min(entry.expires - clock(), 2_147_483_647)),
    ).unref();
  }
  return (purpose, version) => {
    const at = clock();
    for (const [id, entry] of entries) if (at >= entry.expires) discard(id, entry);
    const id = `${purpose}:${version}`;
    const existing = entries.get(id);
    if (existing) return existing.key;
    if (version !== epoch(at)) return;
    const entry: Entry = {
      key: randomBytes(32),
      expires: version * IDENTITY_EPOCH_MS + (purpose === "grant" ? COOKIE_AGE_MS : IDLE_MS),
    };
    entries.set(id, entry);
    schedule(id, entry);
    return entry.key;
  };
}

export function createSyntheticVisitorKeys(
  deployment: string,
  settings: { origin: string; gate: string } | undefined,
  clock = Date.now,
): Omit<SharedGrantSettings, "store"> | undefined {
  if (
    deployment !== "test" ||
    settings?.origin !== VISITOR_CONSENT_TEST_ORIGIN ||
    !/^[a-f0-9]{64}$/u.test(settings.gate)
  )
    return;
  return { keys: epochKeys(clock), cookieSigningKey: randomBytes(32) };
}

async function bounded<T>(fallback: T, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(250);
  try {
    return await Promise.race([
      operation(signal),
      new Promise<T>((resolve) =>
        signal.addEventListener("abort", () => resolve(fallback), { once: true }),
      ),
    ]);
  } catch {
    return fallback;
  }
}

function digest(purpose: Purpose, version: KeyVersion, payload: string, key: Uint8Array) {
  return createHmac("sha256", key)
    .update(
      identityHashInput(purpose, version, new URL(VISITOR_CONSENT_TEST_ORIGIN).hostname, payload),
    )
    .digest("hex");
}

export function visitorGrantAuthority(
  clock: () => number,
  shared?: SharedGrantSettings,
  standaloneKeys?: Keys,
) {
  const store = shared ? shared.store : memoryStore(clock);
  const keys = shared ? shared.keys : (standaloneKeys ?? epochKeys(clock));
  const pendingRevokes = new Map<string, NodeJS.Timeout>();
  let unresolvedUntil = 0;
  function block(key: string | undefined, issuedAtMs: number) {
    if (!shared) return;
    if (!key || (pendingRevokes.size >= 1000 && !pendingRevokes.has(key))) {
      unresolvedUntil = Math.max(
        unresolvedUntil,
        Math.min(issuedAtMs + COOKIE_AGE_MS, clock() + IDLE_MS),
      );
      return;
    }
    if (!pendingRevokes.has(key)) {
      const delay = Math.max(0, Math.min(issuedAtMs + COOKIE_AGE_MS - clock(), IDLE_MS));
      pendingRevokes.set(key, setTimeout(() => pendingRevokes.delete(key), delay).unref());
    }
  }
  function unblock(key: string) {
    clearTimeout(pendingRevokes.get(key));
    pendingRevokes.delete(key);
  }
  const blocked = (key: string) => clock() < unresolvedUntil || pendingRevokes.has(key);
  function keyFor(purpose: Purpose, version: KeyVersion) {
    try {
      const key = keys(purpose, version);
      const other = keys(purpose === "grant" ? "visitor" : "grant", version);
      if (
        !(key instanceof Uint8Array) ||
        key.byteLength < 32 ||
        (other instanceof Uint8Array && Buffer.from(key).equals(Buffer.from(other))) ||
        (shared && Buffer.from(key).equals(Buffer.from(shared.cookieSigningKey)))
      )
        return { unavailable: true };
      return { key };
    } catch {
      return { unavailable: true };
    }
  }
  function hash(purpose: Purpose, version: KeyVersion, payload: string) {
    const result = keyFor(purpose, version);
    if (result.key) return digest(purpose, version, payload, result.key);
  }
  function identity(payload: string, issuedAtMs: number, keyVersion: KeyVersion) {
    const grantKeyVersion = epoch(issuedAtMs);
    const grantKey = keyFor("grant", grantKeyVersion).key;
    const visitorKey = keyFor("visitor", keyVersion).key;
    if (!grantKey || !visitorKey || Buffer.from(grantKey).equals(Buffer.from(visitorKey))) return;
    return {
      grantHash: digest("grant", grantKeyVersion, payload, grantKey),
      grantKeyVersion,
      visitorHash: digest("visitor", keyVersion, payload, visitorKey),
      keyVersion,
    };
  }
  async function read(payload: string, issuedAtMs: number) {
    const grantKeyVersion = epoch(issuedAtMs);
    const grantHash = hash("grant", grantKeyVersion, payload);
    if (!grantHash) return;
    const current = await bounded<Grant | null | undefined>(undefined, (signal) =>
      store.read(grantHash, grantKeyVersion, signal),
    );
    if (!current) return current === null ? null : undefined;
    if (
      current.grantHash !== grantHash ||
      current.grantKeyVersion !== grantKeyVersion ||
      current.issuedAtMs !== issuedAtMs ||
      !Number.isSafeInteger(current.absoluteExpiresAtMs) ||
      current.absoluteExpiresAtMs <= issuedAtMs ||
      current.absoluteExpiresAtMs > issuedAtMs + COOKIE_AGE_MS ||
      !Number.isSafeInteger(current.expiresAtMs) ||
      current.expiresAtMs <= issuedAtMs ||
      current.expiresAtMs > current.absoluteExpiresAtMs ||
      current.expiresAtMs > clock() + IDLE_MS ||
      !Number.isSafeInteger(current.keyVersion) ||
      current.keyVersion < epoch(issuedAtMs) ||
      current.keyVersion > epoch(Math.min(clock(), current.absoluteExpiresAtMs - 1)) ||
      typeof current.accountLinkAllowed !== "boolean" ||
      !Number.isSafeInteger(current.generation) ||
      current.generation < 1
    )
      return;
    const id = identity(payload, issuedAtMs, current.keyVersion);
    if (!id || id.grantHash !== grantHash || current.visitorHash !== id.visitorHash) return;
    return {
      grantHash,
      grantKeyVersion,
      issuedAtMs,
      visitorHash: id.visitorHash,
      generation: current.generation,
      keyVersion: current.keyVersion,
      absoluteExpiresAtMs: current.absoluteExpiresAtMs,
      expiresAtMs: current.expiresAtMs,
      accountLinkAllowed: current.accountLinkAllowed,
    };
  }
  async function refresh(
    current: Grant,
    payload: string,
    eventTimeMs: number,
    choice = current.accountLinkAllowed,
  ) {
    const at = clock();
    if (!Number.isSafeInteger(eventTimeMs) || eventTimeMs < current.issuedAtMs || eventTimeMs > at)
      return;
    const id = identity(payload, current.issuedAtMs, epoch(eventTimeMs));
    if (
      !id ||
      blocked(id.grantHash) ||
      id.keyVersion < current.keyVersion ||
      at >= current.expiresAtMs
    )
      return;
    const grant = {
      ...current,
      ...id,
      expiresAtMs: Math.min(
        current.absoluteExpiresAtMs,
        Math.max(current.expiresAtMs, at + IDLE_MS),
      ),
      generation: current.generation + Number(choice !== current.accountLinkAllowed),
      accountLinkAllowed: choice,
    };
    if (
      Number.isSafeInteger(grant.generation) &&
      (await bounded(false, (signal) => store.update(current.generation, grant, signal))) ===
        true &&
      !blocked(grant.grantHash)
    )
      return grant;
  }
  return {
    async create(payload: string, issuedAtMs: number, absoluteExpiresAtMs: number) {
      const id = identity(payload, issuedAtMs, epoch(issuedAtMs));
      if (
        !id ||
        blocked(id.grantHash) ||
        absoluteExpiresAtMs <= issuedAtMs ||
        absoluteExpiresAtMs > issuedAtMs + COOKIE_AGE_MS
      )
        return false;
      return (
        (await bounded(false, (signal) =>
          store.create(
            {
              ...id,
              generation: 1,
              issuedAtMs,
              absoluteExpiresAtMs,
              expiresAtMs: Math.min(absoluteExpiresAtMs, issuedAtMs + IDLE_MS),
              accountLinkAllowed: false,
            },
            signal,
          ),
        )) === true && !blocked(id.grantHash)
      );
    },
    read,
    refresh,
    async revoke(payload: string, issuedAtMs: number) {
      const at = clock();
      if (at < issuedAtMs) return false;
      if (at >= issuedAtMs + COOKIE_AGE_MS) return true;
      const key = hash("grant", epoch(issuedAtMs), payload);
      block(key, issuedAtMs);
      const current = await read(payload, issuedAtMs);
      if (current === undefined) return false;
      if (!current || at >= current.expiresAtMs) {
        if (key) unblock(key);
        return true;
      }
      const visitorVersions: Array<{ hash: string; keyVersion: KeyVersion }> = [];
      for (
        let version = Math.min(current.keyVersion, epoch(Math.max(issuedAtMs, at - IDLE_MS)));
        version <= epoch(Math.min(at, current.absoluteExpiresAtMs - 1));
        version++
      ) {
        const value = hash("visitor", version, payload);
        if (!value) return false;
        visitorVersions.push({ hash: value, keyVersion: version });
      }
      if (!visitorVersions.length) return false;
      const revoked = await bounded(false, (signal) =>
        store.revoke(
          current.grantHash,
          current.grantKeyVersion,
          current.generation,
          visitorVersions,
          at,
          signal,
        ),
      );
      if (revoked === true) unblock(current.grantHash);
      return revoked === true;
    },
  };
}
