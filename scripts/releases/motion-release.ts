import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkMotionHost,
  digest,
  readMotionHost,
  readMotionRelease,
} from "../../apps/gateway/src/motion-metadata.ts";
import {
  readJson,
  readMotionPointer,
  releaseDirectory,
} from "../../apps/gateway/src/motion-store.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";
import { isReleaseVersion, SHARED_BUILD_FILE } from "../../registry/motion-delivery.ts";
import { artifactFiles, buildMotionArtifact } from "../lib/motion-artifact.ts";

const {
  positionals: [action],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    store: { type: "string" },
    artifact: { type: "string" },
    build: { type: "string" },
    source: { type: "string" },
    registry: { type: "string" },
    host: { type: "string", multiple: true },
    to: { type: "string" },
    expect: { type: "string" },
    actor: { type: "string" },
    reason: { type: "string" },
  },
});

function required(name: keyof typeof values): string {
  const value = values[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Specify --${name}`);
  return value;
}

function target(name: "expect" | "to") {
  const value = required(name);
  if (value === "b4") return null;
  if (!isReleaseVersion(value)) throw new Error(`Invalid Motion release --${name}`);
  return value;
}

async function checkedRelease(artifact: string) {
  const release = readMotionRelease(await readJson(join(artifact, "release.json")));
  const files = await artifactFiles(join(artifact, "files"));
  if (
    Object.keys(files).length !== Object.keys(release.files).length ||
    Object.entries(files).some(([name, hash]) => release.files[name] !== hash)
  ) {
    throw new Error("Motion release files do not match metadata");
  }
  return release;
}

async function install(root: string, artifact: string) {
  const release = await checkedRelease(artifact);
  const parent = join(root, "releases");
  await mkdir(parent, { recursive: true });
  const staged = await mkdtemp(join(parent, ".install-"));
  try {
    await mkdir(join(staged, "files"));
    for (const file of Object.keys(release.files)) {
      const destination = join(staged, "files", file);
      await mkdir(join(destination, ".."), { recursive: true });
      await copyFile(join(artifact, "files", file), destination);
    }
    await writeFile(join(staged, "release.json"), JSON.stringify(release, null, 2) + "\n");
    await checkedRelease(staged);
    const installed = releaseDirectory(root, release.version);
    try {
      await rename(staged, installed);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
      if ((await checkedRelease(installed)).version !== release.version) throw error;
    }
    return release.version;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

async function activate(root: string) {
  const expect = target("expect");
  const to = target("to");
  const actor = required("actor");
  const reason = required("reason");
  const registry = parseRegistry(await readFile(required("registry"), "utf8"));
  if (registry.motionDelivery !== "import-map")
    throw new Error("Registry has not enabled Motion import maps");
  if (to) {
    if (!values.host?.length) throw new Error("Specify --host for every serving shell build");
    const release = await checkedRelease(releaseDirectory(root, to));
    if (release.version !== to) throw new Error("Motion release directory does not match version");
    for (const dir of values.host) {
      const host = readMotionHost(await readJson(join(dir, SHARED_BUILD_FILE)));
      checkMotionHost(release, host, registry.services?.product);
      for (const [url, hash] of Object.entries(host.files)) {
        if (digest(await readFile(join(dir, url))) !== hash) {
          throw new Error(`Motion host asset differs from fingerprint: ${url}`);
        }
      }
    }
  }
  const lock = join(root, ".pointer-lock");
  await mkdir(root, { recursive: true });
  await mkdir(lock);
  try {
    const current = await readMotionPointer(root);
    if (current.active !== expect) throw new Error("Motion pointer changed since it was read");
    if (current.active === to) return;
    current.audit.push({ from: expect, to, at: new Date().toISOString(), actor, reason });
    current.active = to;
    const pending = join(lock, "pointer.json");
    await writeFile(pending, JSON.stringify(current, null, 2) + "\n");
    await rename(pending, join(root, "pointer.json"));
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

try {
  switch (action) {
    case "pack":
      console.log(
        await buildMotionArtifact(required("build"), required("artifact"), required("source")),
      );
      break;
    case "install":
      console.log(await install(resolve(required("store")), resolve(required("artifact"))));
      break;
    case "activate":
      await activate(resolve(required("store")));
      break;
    case "status":
      console.log(JSON.stringify(await readMotionPointer(resolve(required("store"))), null, 2));
      break;
    default:
      throw new Error("Specify pack, install, activate, or status");
  }
} catch (error) {
  console.error(`motion-release: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
