import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { devRuntimeShellEnv } from "../../../scripts/lib/env.ts";

function localStudioEnv(stage: string): NodeJS.ProcessEnv {
  const { PATH, VITE_OD_DEV_RUNTIME } = devRuntimeShellEnv();
  return {
    PATH,
    TMPDIR: resolve(tmpdir()),
    OD_COMPOSE: join(stage, "products.json"),
    OD_SYMBOLS_DIR: join(stage, "symbols"),
    VITE_OD_DEV_RUNTIME,
  };
}

export async function buildLocalStudios(
  parent: string,
  signal: AbortSignal,
): Promise<{ shellDir: string; dispose(): void }> {
  const stage = await mkdtemp(resolve(tmpdir(), "od-studios-"));
  const dispose = () => {
    rmSync(stage, { recursive: true, force: true });
    process.off("exit", dispose);
    signal.removeEventListener("abort", dispose);
  };
  process.once("exit", dispose);
  try {
    const script = resolve(import.meta.dirname, "../scripts/build-studios.ts");
    await new Promise<void>((done, reject) => {
      const child = spawn(
        process.execPath,
        ["--experimental-import-meta-resolve", script, resolve(parent), stage],
        {
          stdio: "inherit",
          env: localStudioEnv(stage),
        },
      );
      const stop = () => child.kill();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      child.once("error", reject);
      child.once("close", (code) => {
        signal.removeEventListener("abort", stop);
        if (code === 0) done();
        else
          reject(
            new Error("Studio build failed. Check both pilot/mfe checkouts and dependencies."),
          );
      });
    });
    signal.throwIfAborted();
    signal.addEventListener("abort", dispose, { once: true });
    return { shellDir: join(stage, "shell"), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
