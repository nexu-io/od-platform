import { createPublicKey, verify } from "node:crypto";
import { isRecord } from "../../../../registry/motion-delivery.ts";

export type AccessVerifier = (request: Request, audience: string) => Promise<boolean>;

function object(segment: string): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  if (!isRecord(value)) throw new Error("Invalid Access token");
  return value;
}

export function accessVerifier(
  issuer: string,
  fetcher: typeof fetch,
  clock: () => number,
): AccessVerifier {
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/u.test(issuer))
    throw new Error("Invalid Access issuer");
  let cached: { keys: unknown[]; until: number } | undefined;
  let pending: Promise<unknown[]> | undefined;
  async function keys() {
    if (cached && cached.until > clock()) return cached.keys;
    pending ??= (async () => {
      const response = await fetcher(`${issuer}/cdn-cgi/access/certs`, {
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      const value: unknown = response.ok ? await response.json() : null;
      if (!isRecord(value) || !Array.isArray(value.keys))
        throw new Error("Access keys unavailable");
      cached = { keys: value.keys, until: clock() + 60_000 };
      return cached.keys;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  return async (request, audience) => {
    try {
      const token = request.headers.get("cf-access-jwt-assertion") ?? "";
      if (token.length > 16_384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(token)) return false;
      const [head, body, signature] = token.split(".") as [string, string, string];
      const header = object(head);
      const claims = object(body);
      const seconds = clock() / 1000;
      if (
        header.alg !== "RS256" ||
        typeof header.kid !== "string" ||
        claims.iss !== issuer ||
        claims.type !== "app" ||
        !Array.isArray(claims.aud) ||
        claims.aud.length !== 1 ||
        claims.aud[0] !== audience ||
        typeof claims.exp !== "number" ||
        claims.exp <= seconds ||
        typeof claims.iat !== "number" ||
        claims.iat > seconds ||
        (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > seconds)) ||
        typeof claims.sub !== "string" ||
        !claims.sub ||
        typeof claims.email !== "string" ||
        !claims.email
      )
        return false;
      const jwk = (await keys()).find(
        (key): key is { kty: "RSA"; n: string; e: string } =>
          isRecord(key) &&
          key.kid === header.kid &&
          key.kty === "RSA" &&
          key.alg === "RS256" &&
          key.use === "sig" &&
          typeof key.n === "string" &&
          typeof key.e === "string",
      );
      if (!jwk) return false;
      return verify(
        "RSA-SHA256",
        Buffer.from(`${head}.${body}`),
        createPublicKey({ key: jwk, format: "jwk" }),
        Buffer.from(signature, "base64url"),
      );
    } catch {
      console.warn("Preview Access verification failed");
      return false;
    }
  };
}
