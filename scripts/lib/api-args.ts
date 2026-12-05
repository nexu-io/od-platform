// Command line of scripts/check-api.mjs. Parsing is strict: an option without its value, an
// empty value, an unknown option or both bases at once is a usage error. None of them may turn
// into a run that quietly skips the base comparison.
import { parseArgs } from "node:util";

export const USAGE =
  "usage: node scripts/check-api.mjs [--update] [--base <commit> | --merge-base <ref>]";

/**
 * @param {string[]} argv the arguments after the script path
 * @returns {{ update: boolean, base: string | undefined, mergeBase: string | undefined }}
 * @throws {Error} on a usage error, with a message that names the option
 */
export function parseApiArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      update: { type: "boolean", default: false },
      base: { type: "string" },
      "merge-base": { type: "string" },
    },
  });
  const { update = false, base, "merge-base": mergeBase } = values;
  for (const [name, value] of [
    ["--base", base],
    ["--merge-base", mergeBase],
  ]) {
    if (value !== undefined && value.trim() === "") throw new Error(`${name} needs a value`);
  }
  if (base !== undefined && mergeBase !== undefined) {
    throw new Error("use --base or --merge-base, not both");
  }
  return { update, base, mergeBase };
}
