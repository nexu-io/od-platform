// Runs pnpm the way the calling `pnpm <script>` was started (corepack, a standalone binary or
// a global install), so nested commands use the pinned version.
import { execFileSync } from "node:child_process";
import { npmExecPath } from "./env.mjs";

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {import("node:child_process").StdioOptions} [stdio]
 */
export function pnpm(args, cwd, stdio = "inherit") {
  const exec = npmExecPath;
  const [command, prefix] =
    exec && /pnpm/.test(exec)
      ? /\.[cm]?js$/.test(exec)
        ? [process.execPath, [exec]]
        : [exec, []]
      : ["pnpm", []];
  execFileSync(command, [...prefix, ...args], { cwd, stdio });
}
