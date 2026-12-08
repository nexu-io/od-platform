import { readReceiptWarnings, warnSymbols, type SymbolRelease } from "./lib/symbol-receipt.ts";

const [digest, source, path, manifestHash, motion] = process.argv.slice(2);
if (!digest || !/^sha256:[a-f0-9]{64}$/.test(digest) || !source || !/^[a-f0-9]{40}$/.test(source)) {
  throw new Error("Specify the registered gateway release tuple");
}
const expected: SymbolRelease = {
  product: "shell",
  digest,
  source,
  ...(motion && { motionSource: motion === "none" ? null : motion }),
};
const warnings = readReceiptWarnings(path, expected, manifestHash || undefined);
if (
  !manifestHash &&
  warnings.every((warning) => ["sentry-not-uploaded", "archive-not-uploaded"].includes(warning))
) {
  warnings.push("missing-metadata");
}
warnSymbols(expected, warnings);
console.log(
  `Symbol upload audit: shell@${digest}: ${warnings.length ? warnings.join(", ") : "uploaded"}`,
);
