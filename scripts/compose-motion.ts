import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { compositionEnv } from "./lib/env.ts";
import { pnpm } from "./lib/pnpm.ts";

const root = resolve(import.meta.dirname, "..");
const work = join(root, ".compose");
const defaultOutDir = join(work, "dist");
const packageName = "@opendesignai/motion";
const modules = join(work, "node_modules");
const packageDir = join(modules, packageName);
const lock = join(work, "build.lock");
const composition = join(work, "composition.json");
const forbidden = "Motion(?:Editor|Studio)Host|[Ee]ditor";

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        "motion-dir": { type: "string" },
        tarball: { type: "string" },
        "out-dir": { type: "string", default: defaultOutDir },
        "require-capability": { type: "string" },
      },
    });
    const motionDir = values["motion-dir"] ? resolve(values["motion-dir"]) : undefined;
    const tarball = values.tarball ? resolve(values.tarball) : undefined;
    composeMotion({
      motionDir,
      tarball,
      outDir: resolve(values["out-dir"]),
      requireCapability: values["require-capability"],
    });
  } catch (error) {
    console.error(`compose-motion: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

export function composeMotion({
  motionDir: dir,
  tarball,
  outDir,
  requireCapability,
  buildDependencies = true,
}: {
  motionDir?: string | undefined;
  tarball?: string | undefined;
  outDir: string;
  requireCapability?: string | undefined;
  buildDependencies?: boolean;
}) {
  if (Boolean(dir) === Boolean(tarball)) {
    throw new Error("Specify exactly one of --motion-dir <path> or --tarball <path>.");
  }
  if (requireCapability !== undefined && contains(defaultOutDir, outDir)) {
    throw new Error("--require-capability is test-only and needs a separate --out-dir.");
  }
  if (
    contains(outDir, work) ||
    contains(outDir, modules) ||
    contains(modules, outDir) ||
    contains(lock, outDir)
  ) {
    throw new Error("--out-dir must be separate from the composition files.");
  }
  if (dir && contains(outDir, dir)) throw new Error("--out-dir would overwrite the Motion input.");
  if (tarball && contains(outDir, tarball)) {
    throw new Error("--out-dir would overwrite the Motion tarball.");
  }

  if ((dir && contains(packageDir, dir)) || (tarball && contains(packageDir, tarball))) {
    throw new Error("Motion input must be outside the staging directory.");
  }

  mkdirSync(work, { recursive: true });
  mkdirSync(lock);
  try {
    rmSync(packageDir, { recursive: true, force: true });
    mkdirSync(packageDir, { recursive: true });
    stageMotion(dir, tarball);
    writeFileSync(composition, JSON.stringify({ products: [packageName] }));
    if (requireCapability !== undefined) {
      const path = createRequire(composition).resolve(`${packageName}/open-design.json`);
      const manifest = JSON.parse(readFileSync(path, "utf8")) as { od: { capabilities: string[] } };
      manifest.od.capabilities.push(requireCapability);
      rmSync(path);
      writeFileSync(path, JSON.stringify(manifest));
    }
    if (buildDependencies) {
      pnpm(["--filter", "@opendesignai/shell^...", "-r", "run", "build"], root);
    }
    pnpm(
      [
        "--filter",
        "@opendesignai/shell",
        "build",
        "--config",
        "vite/compose-motion.config.ts",
        "--manifest",
        "--outDir",
        outDir,
        "--emptyOutDir",
      ],
      root,
      "inherit",
      compositionEnv(composition),
    );
    checkFirstLoad(outDir);
  } finally {
    rmdirSync(lock);
  }
}

function contains(parent: string, path: string): boolean {
  const fromParent = relative(parent, path);
  return !isAbsolute(fromParent) && fromParent !== ".." && !fromParent.startsWith(`..${sep}`);
}

function stageMotion(dir: string | undefined, tarball: string | undefined) {
  if (tarball) {
    execFileSync(
      "tar",
      [
        "-xzf",
        tarball,
        "--strip-components",
        "1",
        "-C",
        packageDir,
        "package/package.json",
        "package/open-design.json",
        "package/dist",
      ],
      { stdio: "inherit" },
    );
  } else if (dir) {
    const workspacePackage = join(dir, "packages", "motion");
    const source = existsSync(join(workspacePackage, "package.json")) ? workspacePackage : dir;
    for (const file of ["package.json", "open-design.json", "dist"]) {
      cpSync(join(source, file), join(packageDir, file), { recursive: true });
    }
  }
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    name?: string;
    private?: boolean;
  };
  if (pkg.name !== packageName || pkg.private !== true) {
    throw new Error(`Expected the private ${packageName} package.`);
  }
}

function checkFirstLoad(dir: string) {
  const result = spawnSync(
    process.execPath,
    [
      join(root, "scripts/check-first-load.ts"),
      "--dir",
      dir,
      "--forbid-entry-pattern",
      forbidden,
      "--json",
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (result.error) throw result.error;
  if (result.stdout) {
    const reportPath = join(dir, ".vite", "first-load.json");
    writeFileSync(reportPath, result.stdout);
    const report = JSON.parse(result.stdout) as {
      firstLoad: { total: { rawBytes: number; gzipBytes: number } };
      violations: string[];
    };
    const { rawBytes, gzipBytes } = report.firstLoad.total;
    console.log(`Shell first load: ${rawBytes} B raw, ${gzipBytes} B gzip. Report: ${reportPath}`);
    for (const violation of report.violations) console.error(violation);
  }
  if (result.status !== 0) throw new Error("Shell first-load check failed.");
}
