import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isRecord } from "../../../registry/motion-delivery.ts";
import { STATISTICS_CONSENT_COOKIE } from "../../../registry/statistics-consent.ts";
import type { ReleaseAudience } from "./pointers/model.ts";

type Subject = ReleaseAudience["subject"];

const opaque = /^[A-Za-z0-9_-]{43}$/u;
const version = /^[1-9][0-9]{0,5}$/u;
const number = /^[1-9][0-9]{0,15}$/u;
export const clockSkewMs = 5_000;
export const choiceLifetimeMs = 5 * 60_000;
export const consentLifetimeMs = 24 * 60 * 60_000;

function keyBytes(value: unknown) {
  if (typeof value !== "string" || !opaque.test(value)) throw new Error("Invalid consent key");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== value)
    throw new Error("Invalid consent key");
  return bytes;
}

function mac(key: Buffer, purpose: string, value: unknown) {
  return createHmac("sha256", key)
    .update(JSON.stringify(["od-statistics-consent-v1", "test", purpose, value]))
    .digest("base64url");
}

function matches(expected: string, supplied: string) {
  return opaque.test(supplied) && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}

export function consentKeys(value: unknown) {
  if (
    !isRecord(value) ||
    typeof value.active !== "string" ||
    !version.test(value.active) ||
    !isRecord(value.signing) ||
    Object.keys(value.signing).length > 4
  )
    throw new Error("Invalid consent key ring");
  const active = value.active;
  const lookup = keyBytes(value.lookup);
  const keys = new Map<string, Buffer>();
  for (const [id, raw] of Object.entries(value.signing)) {
    if (!version.test(id)) throw new Error("Invalid consent key version");
    const key = keyBytes(raw);
    if (key.equals(lookup) || [...keys.values()].some((previous) => previous.equals(key)))
      throw new Error("Consent keys must be distinct");
    keys.set(id, key);
  }
  const signer = keys.get(active);
  if (!signer) throw new Error("Missing active consent key");

  function signed(purpose: string, parts: readonly string[]) {
    return [...parts, mac(signer!, purpose, parts)].join(".");
  }

  function verify(purpose: string, raw: string, count: number) {
    if (raw.length > 256) return;
    const parts = raw.split(".");
    const signature = parts.pop();
    const key = keys.get(parts[0] ?? "");
    return key &&
      signature &&
      parts.length === count &&
      matches(mac(key, purpose, parts), signature)
      ? parts
      : undefined;
  }

  return {
    subjectKey(subject: Subject) {
      return mac(lookup, "subject", [subject.kind, subject.id]);
    },
    newVisitor() {
      return randomBytes(32).toString("base64url");
    },
    visitorCookie(id: string, issuedAt: number, expiresAt: number, now: number) {
      const token = signed("visitor", [active, id, String(issuedAt), String(expiresAt)]);
      return `${STATISTICS_CONSENT_COOKIE}=${token}; Max-Age=${Math.max(0, Math.floor((expiresAt - now) / 1000))}; Path=/; Secure; HttpOnly; SameSite=Lax`;
    },
    verifyVisitor(raw: string, now: number) {
      const parts = verify("visitor", raw, 4);
      const id = parts?.[1];
      const issued = parts?.[2];
      const expiry = parts?.[3];
      if (
        !id ||
        !opaque.test(id) ||
        !issued ||
        !number.test(issued) ||
        !expiry ||
        !number.test(expiry)
      )
        return;
      const issuedAt = Number(issued);
      const expiresAt = Number(expiry);
      if (
        !Number.isSafeInteger(issuedAt) ||
        issuedAt > now + clockSkewMs ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now ||
        expiresAt <= issuedAt ||
        expiresAt > issuedAt + consentLifetimeMs
      )
        return;
      return { id, issuedAt, expiresAt };
    },
    revision(subjectKey: string, revision: string | undefined, now: number) {
      const expiresAt = String(now + choiceLifetimeMs);
      const parts = [active, expiresAt];
      return [...parts, mac(signer, "choice", [parts, subjectKey, revision ?? null])].join(".");
    },
    verifyRevision(raw: string, subjectKey: string, revision: string | undefined, now: number) {
      const [id, expiry, signature, extra] = raw.split(".");
      const key = keys.get(id ?? "");
      if (!key || !expiry || !number.test(expiry) || !signature || extra !== undefined)
        return false;
      const expiresAt = Number(expiry);
      return (
        Number.isSafeInteger(expiresAt) &&
        expiresAt > now &&
        expiresAt <= now + choiceLifetimeMs + clockSkewMs &&
        matches(mac(key, "choice", [[id, expiry], subjectKey, revision ?? null]), signature)
      );
    },
  };
}
