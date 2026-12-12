// Offline replay only. The operator supplies an independently approved policy,
// complete provider history for this input across runs and a pinned public key.
// No key or signature is read from the job report itself.
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { judgeAttempts } from "./lib/ci-attempt.ts";

const [expected, provider, key, signature, ...extra] = process.argv.slice(2);
if (!expected || !provider || Boolean(key) !== Boolean(signature) || extra.length)
  throw new Error(
    "Usage: check-ci-attempt.ts policy.json history.json [controller.pem signature.bin]",
  );
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const policy = read(expected);
const history = read(provider);
if (!Array.isArray(history) || typeof policy.readOnly !== "boolean" || !Array.isArray(policy.rows))
  throw new Error("Invalid policy or provider history");
const decision = judgeAttempts(
  policy,
  history,
  key && signature
    ? {
        controller: createPublicKey(readFileSync(key)),
        signature: readFileSync(signature),
      }
    : undefined,
);
console.log(
  JSON.stringify({
    decision,
    first: judgeAttempts(policy, history.slice(0, 1)),
    attempts: history.length,
  }),
);
if (decision !== "pass") process.exitCode = 1;
