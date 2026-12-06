// Runs pnpm the way the calling `pnpm <script>` was started (corepack, a standalone binary or
// a global install), so nested commands use the pinned version.
import { execFileSync, type StdioOptions } from "node:child_process";
import { npmExecPath } from "./env.ts";

export function pnpm(
  args: string[],
  cwd: string,
  stdio: StdioOptions = "inherit",
  env?: NodeJS.ProcessEnv,
) {
  const exec = npmExecPath;
  const [command, prefix] =
    exec && /pnpm/.test(exec)
      ? /\.[cm]?js$/.test(exec)
        ? [process.execPath, [exec]]
        : [exec, []]
      : ["pnpm", []];
  execFileSync(command, [...prefix, ...args], { cwd, stdio, env });
}
