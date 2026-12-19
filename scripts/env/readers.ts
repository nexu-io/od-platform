import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import design from "../lib/design-gateway.json" with { type: "json" };
import type { Readers } from "./types.ts";

const execute = promisify(execFile);

async function output(command: string, args: string[]) {
  try {
    const { stdout } = await execute(command, args, {
      timeout: 25_000,
      maxBuffer: 24 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return { failed: true };
  }
}

async function json(command: string, args: string[]): Promise<unknown> {
  const text = await output(command, args);
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { failed: true };
  }
}

async function http(url: string, path: string, options: string[]) {
  const text = await output("curl", [
    "-q",
    "--silent",
    "--fail",
    "--max-time",
    "15",
    "--proto",
    "=https",
    "--write-out",
    "\n%{http_code}",
    "--header",
    "Cache-Control: no-cache",
    ...options,
    new URL(path, url).href,
  ]);
  return typeof text === "string" && text.endsWith("\n200") ? text.slice(0, -4) : null;
}

export function liveReaders(directory: string | undefined): Readers {
  return {
    orbit: (args) => json("orbit", args),
    kube: (config, namespace, args) =>
      json("kubectl", [
        "--context",
        config.context,
        "-n",
        namespace,
        "get",
        ...args,
        "-o",
        "json",
        "--request-timeout=15s",
      ]),
    async header(url) {
      const text = await http(url, "/readyz", ["--head"]);
      return text?.match(/^x-od-release:\s*(sha256:[a-f0-9]{64})\s*$/im)?.[1] ?? null;
    },
    async registry(url) {
      const text = await http(url, "/__od/registry", []);
      if (text === null) return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return { failed: true };
      }
    },
    archive: (config, digest, fixedDesign) =>
      json("aws", [
        "s3",
        "cp",
        `s3://${config.bucket}/${fixedDesign ? "fixed-design-shell/test/" + design.source + "/" : ""}assets/.od-releases/${digest}/manifest.json`,
        "-",
        "--region",
        config.region,
        "--only-show-errors",
      ]),
    async evidence(scope, name) {
      if (!directory) return null;
      try {
        return JSON.parse(
          await readFile(join(directory, scope.environment, scope.app, name + ".json"), "utf8"),
        ) as unknown;
      } catch {
        return { failed: true };
      }
    },
    now: Date.now,
  };
}
