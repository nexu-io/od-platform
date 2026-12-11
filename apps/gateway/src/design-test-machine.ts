import { createHash, createPublicKey, createVerify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DESIGN_MACHINE_ALLOWLIST_PATH } from "../../../registry/design-test-machine.ts";
import { isRecord } from "../../../registry/motion-delivery.ts";

type MachineDecision = "unmatched" | "denied" | "admitted";
export type MachineDenyReason =
  | "allowlist_missing_or_invalid"
  | "allowlist_digest_mismatch"
  | "allowlist_deadline_expired"
  | "allowlist_deadline_too_far"
  | "jwt_header"
  | "jwt_algorithm"
  | "jwt_kid"
  | "jwt_issuer"
  | "jwt_type"
  | "jwt_audience_scalar_mismatch"
  | "jwt_audience_array_mismatch"
  | "jwt_audience_array_multiple"
  | "jwt_audience_shape"
  | "jwt_subject"
  | "jwt_email_present"
  | "jwt_expiry_invalid"
  | "jwt_expired"
  | "jwt_issued_at_invalid"
  | "jwt_issued_at_future"
  | "jwt_not_before_invalid"
  | "jwt_not_before_future"
  | "jwks_unavailable"
  | "jwks_key_unavailable"
  | "jwt_signature"
  | "jwt_signature_error";
export type DesignMachineVerifier = (
  request: Request,
  reportDeny?: (reason: MachineDenyReason) => void,
) => Promise<MachineDecision>;
type Allowlist = { schema: 1; clientIdSha256: string; expiresAt: string };

function decode(segment: string): Record<string, unknown> | undefined {
  try {
    const obj: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return isRecord(obj) ? obj : undefined;
  } catch {
    console.warn("Design machine JSON rejected");
    return;
  }
}

function allowlist(raw: string): Allowlist | undefined {
  if (raw.length > 1024) return;
  try {
    const obj: unknown = JSON.parse(raw);
    if (
      !isRecord(obj) ||
      Object.keys(obj).length !== 3 ||
      obj.schema !== 1 ||
      typeof obj.clientIdSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(obj.clientIdSha256) ||
      typeof obj.expiresAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(obj.expiresAt) ||
      !Number.isFinite(Date.parse(obj.expiresAt))
    )
      return;
    return { schema: 1, clientIdSha256: obj.clientIdSha256, expiresAt: obj.expiresAt };
  } catch {
    console.warn("Design machine JSON rejected");
    return;
  }
}

export function designMachineVerifier(
  issuer: string,
  audience: string,
  path: string,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
  read: (path: string) => Promise<string> = (file) => readFile(file, "utf8"),
): DesignMachineVerifier {
  if (
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/u.test(issuer) ||
    !/^[a-f0-9]{64}$/u.test(audience) ||
    path !== DESIGN_MACHINE_ALLOWLIST_PATH
  )
    throw new Error("Invalid fixed Test Design machine verifier");
  let keys: readonly unknown[] = [];
  let refreshAt = 0;
  let loading: Promise<void> | undefined;
  async function keyFor(kid: string) {
    if (now() >= refreshAt) {
      loading ??= (async () => {
        const response = await fetcher(issuer + "/cdn-cgi/access/certs", {
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Access keys unavailable");
        const document: unknown = await response.json();
        if (!isRecord(document) || !Array.isArray(document.keys))
          throw new Error("Access keys unavailable");
        keys = document.keys;
        refreshAt = now() + 60_000;
      })().finally(() => {
        loading = undefined;
      });
      await loading;
    }
    const key = keys.find(
      (candidate): candidate is { kty: "RSA"; n: string; e: string } =>
        isRecord(candidate) &&
        candidate.kid === kid &&
        candidate.kty === "RSA" &&
        candidate.alg === "RS256" &&
        candidate.use === "sig" &&
        typeof candidate.n === "string" &&
        typeof candidate.e === "string",
    );
    return key;
  }
  // Remember recently configured identities to deny them even during projection removal/rotation.
  // The operator revokes the edge policy and token before removing the projection, including on restart.
  const guardedDigests = new Set<string>();
  return async (request, reportDeny) => {
    const deny = (reason: MachineDenyReason): MachineDecision => {
      reportDeny?.(reason);
      return "denied";
    };
    const token = request.headers.get("cf-access-jwt-assertion") ?? "";
    if (token.length > 16_384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(token)) return "unmatched";
    const [head, body, signature] = token.split(".") as [string, string, string];
    const claims = decode(body);
    if (
      !claims ||
      typeof claims.common_name !== "string" ||
      !claims.common_name ||
      claims.common_name.length > 256
    )
      return "unmatched";
    const digest = createHash("sha256").update(claims.common_name).digest("hex");
    const permitted = await read(path).then(allowlist, () => {
      // fail-open: the optional projection is intentionally absent between rehearsals; no machine admission is granted.
      return undefined;
    });
    if (permitted && !guardedDigests.has(permitted.clientIdSha256)) {
      guardedDigests.add(permitted.clientIdSha256);
      if (guardedDigests.size > 64) {
        const oldest = guardedDigests.values().next().value;
        if (oldest) guardedDigests.delete(oldest);
      }
    }
    if (!guardedDigests.has(digest)) return "unmatched";
    const time = now();
    const until = permitted ? Date.parse(permitted.expiresAt) : 0;
    // The machine identity checks and their ordering remain independent of the human verifier.
    if (!permitted) return deny("allowlist_missing_or_invalid");
    if (digest !== permitted.clientIdSha256) return deny("allowlist_digest_mismatch");
    if (until <= time) return deny("allowlist_deadline_expired");
    if (until > time + 3_660_000) return deny("allowlist_deadline_too_far");
    const header = decode(head);
    const seconds = time / 1000;
    if (!header) return deny("jwt_header");
    if (header.alg !== "RS256") return deny("jwt_algorithm");
    if (typeof header.kid !== "string") return deny("jwt_kid");
    if (claims.iss !== issuer) return deny("jwt_issuer");
    if (claims.type !== "app") return deny("jwt_type");
    // RFC 7519 permits either representation of a single audience; never accept a multi-audience token.
    if (typeof claims.aud === "string") {
      if (claims.aud !== audience) return deny("jwt_audience_scalar_mismatch");
    } else if (Array.isArray(claims.aud)) {
      if (claims.aud.length > 1) return deny("jwt_audience_array_multiple");
      if (claims.aud.length !== 1 || typeof claims.aud[0] !== "string")
        return deny("jwt_audience_shape");
      if (claims.aud[0] !== audience) return deny("jwt_audience_array_mismatch");
    } else {
      return deny("jwt_audience_shape");
    }
    if (claims.sub !== "") return deny("jwt_subject");
    if (claims.email !== undefined) return deny("jwt_email_present");
    if (typeof claims.exp !== "number") return deny("jwt_expiry_invalid");
    if (claims.exp <= seconds) return deny("jwt_expired");
    if (typeof claims.iat !== "number") return deny("jwt_issued_at_invalid");
    if (claims.iat > seconds) return deny("jwt_issued_at_future");
    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== "number") return deny("jwt_not_before_invalid");
      if (claims.nbf > seconds) return deny("jwt_not_before_future");
    }
    let jwk: Awaited<ReturnType<typeof keyFor>>;
    try {
      jwk = await keyFor(header.kid);
    } catch {
      return deny("jwks_unavailable");
    }
    if (!jwk) return deny("jwks_key_unavailable");
    try {
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${head}.${body}`);
      return verifier.verify(
        createPublicKey({ key: jwk, format: "jwk" }),
        Buffer.from(signature, "base64url"),
      )
        ? "admitted"
        : deny("jwt_signature");
    } catch {
      return deny("jwt_signature_error");
    }
  };
}
