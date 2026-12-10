export const VISITOR_CONSENT_PATH = "/__od/visitor-consent";
export const VISITOR_CONSENT_TEST_ORIGIN = "https://apps-test.powerformer.net";
export const IDENTITY_EPOCH_MS = 30 * 86_400_000;

export type Hash = string;
export type KeyVersion = number;
export type Grant = {
  grantHash: Hash;
  grantKeyVersion: KeyVersion;
  generation: number;
  visitorHash: Hash;
  keyVersion: KeyVersion;
  issuedAtMs: number;
  absoluteExpiresAtMs: number;
  expiresAtMs: number;
  accountLinkAllowed: boolean;
};
export type SyntheticGate =
  | { trustedSynthetic: false }
  | { trustedSynthetic: true; grant: Grant | null };

export interface GrantStore {
  create(grant: Grant, signal: AbortSignal): Promise<boolean>;
  // Null means authoritative absent/inactive; unavailable reads reject or abort.
  read(grantHash: Hash, grantKeyVersion: KeyVersion, signal: AbortSignal): Promise<Grant | null>;
  update(expectedGeneration: number, grant: Grant, signal: AbortSignal): Promise<boolean>;
  revoke(
    grantHash: Hash,
    grantKeyVersion: KeyVersion,
    expectedGeneration: number,
    visitorVersions: ReadonlyArray<{ hash: Hash; keyVersion: KeyVersion }>,
    revokedAtMs: number,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export function identityKeyVersion(eventTimeMs: number): KeyVersion {
  return 1 + Math.floor(eventTimeMs / IDENTITY_EPOCH_MS);
}

export function identityHashInput(
  purpose: "grant" | "visitor" | "account" | "session",
  version: KeyVersion,
  issuer: string,
  canonicalInput: string,
): string {
  return JSON.stringify(["od-traffic-v1", "test", purpose, version, issuer, canonicalInput]);
}
