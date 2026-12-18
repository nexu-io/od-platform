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
import { MOTION_PACKAGE } from "../registry/motion-delivery.ts";
import {
  bindMotionSymbols,
  checkedSymbolStage,
  newSymbolStage,
  selectPackageMaps,
} from "./lib/composition-symbols.ts";
import { compositionEnv } from "./lib/env.ts";
import { pnpm } from "./lib/pnpm.ts";
import { assertPublicTree } from "./lib/public-tree.ts";

const root = resolve(import.meta.dirname, "..");
const work = join(root, ".compose");
const defaultOutDir = join(work, "dist");
const packageName = MOTION_PACKAGE;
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
        mode: { type: "string", default: "b4" },
        source: { type: "string" },
        artifact: { type: "string" },
        "package-maps": { type: "string" },
        "legacy-package-maps": { type: "boolean", default: false },
        "symbols-dir": { type: "string" },
        "remote-symbols-dir": { type: "string" },
      },
    });
    const motionDir = values["motion-dir"] ? resolve(values["motion-dir"]) : undefined;
    const tarball = values.tarball ? resolve(values.tarball) : undefined;
    if (
      values.mode !== "b4" &&
      values.mode !== "remote" &&
      values.mode !== "artifact" &&
      values.mode !== "distribution"
    ) {
      throw new Error("Expected --mode b4, remote, artifact, or distribution.");
    }
    const artifact = values.artifact ? resolve(values.artifact) : undefined;
    composeMotion({
      motionDir,
      tarball,
      outDir: resolve(values["out-dir"]),
      requireCapability: values["require-capability"],
      mode: values.mode,
      artifact,
      source: values.source,
      packageMaps: values["package-maps"],
      legacyPackageMaps: values["legacy-package-maps"],
      symbolsDir: values["symbols-dir"] ? resolve(values["symbols-dir"]) : undefined,
      remoteSymbolsDir: values["remote-symbols-dir"]
        ? resolve(values["remote-symbols-dir"])
        : undefined,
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
  mode = "b4",
  artifact,
  source,
  packageMaps,
  legacyPackageMaps = false,
  symbolsDir,
  remoteSymbolsDir,
}: {
  motionDir?: string | undefined;
  tarball?: string | undefined;
  outDir: string;
  requireCapability?: string | undefined;
  buildDependencies?: boolean;
  mode?: "b4" | "remote" | "artifact" | "distribution";
  artifact?: string | undefined;
  source?: string | undefined;
  packageMaps?: string | undefined;
  legacyPackageMaps?: boolean;
  symbolsDir?: string | undefined;
  remoteSymbolsDir?: string | undefined;
}) {
  if (Boolean(dir) === Boolean(tarball)) {
    throw new Error("Specify exactly one of --motion-dir <path> or --tarball <path>.");
  }
  if (mode !== "b4" && (!artifact || !/^[a-f0-9]{40}$/.test(source ?? ""))) {
    throw new Error("Remote composition requires --artifact and a 40-character --source commit.");
  }
  if (mode === "b4" && (artifact || source)) {
    throw new Error("--artifact and --source require remote or artifact mode.");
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

  if (
    artifact &&
    (existsSync(artifact) ||
      contains(outDir, artifact) ||
      contains(modules, artifact) ||
      contains(lock, artifact))
  ) {
    throw new Error(
      "--artifact must be a new directory outside the shell output and staging paths.",
    );
  }
  if (legacyPackageMaps && (mode !== "b4" || contains(defaultOutDir, outDir))) {
    throw new Error("Legacy package maps are only allowed for separate B4 compatibility outputs");
  }
  const maps = selectPackageMaps({
    motionDir: dir,
    tarball,
    packageMaps,
    legacyPackageMaps,
    source,
  });
  const shellBuild = mode === "b4" || mode === "remote";
  if ((symbolsDir && !shellBuild) || (remoteSymbolsDir && mode === "b4")) {
    throw new Error(
      "Use --symbols-dir for a shell build and --remote-symbols-dir for an independent release",
    );
  }
  const protectedPaths = [
    outDir,
    modules,
    lock,
    ...[artifact, maps, dir, tarball].filter((path): path is string => Boolean(path)),
  ];
  const shellSymbols = shellBuild
    ? checkedSymbolStage(protectedPaths, symbolsDir ?? newSymbolStage(outDir))
    : undefined;
  const remoteSymbols = artifact
    ? checkedSymbolStage(
        [...protectedPaths, ...(shellSymbols ? [shellSymbols] : [])],
        remoteSymbolsDir ?? newSymbolStage(artifact),
      )
    : undefined;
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
    if (shellSymbols) {
      buildMotionVite(
        "compose-motion.config.ts",
        outDir,
        maps,
        shellSymbols,
        mode === "remote" ? ["--mode", "motion-remote"] : [],
      );
      checkFirstLoad(outDir);
    }
    if (artifact && source && remoteSymbols) {
      const build = join(lock, "remote");
      buildMotionVite("remote-motion.config.ts", build, maps, remoteSymbols);
      if (mode === "distribution") {
        cpSync(build, artifact, { recursive: true, force: false, errorOnExist: true });
        return;
      }
      execFileSync(
        process.execPath,
        [
          join(root, "scripts/releases/motion-release.ts"),
          "pack",
          "--build",
          build,
          "--artifact",
          artifact,
          "--source",
          source,
        ],
        { stdio: "inherit" },
      );
      bindMotionSymbols(remoteSymbols, artifact);
    }
  } finally {
    if (mode === "b4") rmdirSync(lock);
    else rmSync(lock, { recursive: true, force: true });
  }
}

function buildMotionVite(
  config: string,
  outDir: string,
  maps: string | undefined,
  symbols: string,
  options: string[] = [],
) {
  pnpm(
    [
      "--filter",
      "@opendesignai/shell",
      "build",
      "--config",
      `vite/${config}`,
      "--manifest",
      "--outDir",
      outDir,
      "--emptyOutDir",
      ...options,
    ],
    root,
    "inherit",
    compositionEnv(composition, maps, symbols),
  );
  assertPublicTree(outDir);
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
