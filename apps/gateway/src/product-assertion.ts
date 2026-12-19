import { createPrivateKey, createPublicKey, createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { GatewayOptions } from "./app.ts";
function seconds(value: string | undefined, invalid: () => never) {
  if (!value || !/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid();
  return Number(value);
}

export function signingKey(settings: NonNullable<GatewayOptions["gameSigning"]>, product: string) {
  function invalid(): never {
    throw new Error("Invalid " + product + " signing configuration");
  }
  const { kid, path } = settings;
  const start = seconds(settings.start, invalid);
  const end = seconds(settings.end, invalid);
  if (
    !kid ||
    !/^[\w-]{1,64}$/u.test(kid) ||
    end <= start ||
    end - start > 86400 ||
    !path ||
    !isAbsolute(path)
  )
    invalid();
  try {
    const pem = readFileSync(path, "utf8").trim().replaceAll("\r\n", "\n");
    if (!/^-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PRIVATE KEY-----$/u.test(pem))
      invalid();
    const key = createPrivateKey(pem);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      key.export({ format: "pem", type: "pkcs8" }).toString().trim() !== pem
    )
      invalid();
    const fingerprint = createHash("sha256")
      .update(createPublicKey(key).export({ type: "spki", format: "der" }))
      .digest("hex");
    return { key, kid, start, end, fingerprint };
  } catch {
    invalid();
  }
}

type Signer = NonNullable<ReturnType<typeof signingKey>>;
export function inWindow({ start, end }: Pick<Signer, "start" | "end">, now: number) {
  return now >= start && now + 30 <= end;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function assertion(config: Signer, typ: string, claims: object) {
  const input = encode({ alg: "EdDSA", typ, kid: config.kid }) + "." + encode(claims);
  return input + "." + sign(null, Buffer.from(input), config.key).toString("base64url");
}
