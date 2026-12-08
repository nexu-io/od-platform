import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import SentryCli from "@sentry/cli";
import { parseAst, type Plugin, type Rolldown } from "vite";
import { MOTION_PACKAGE, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { SOURCE_MAP_PATH } from "../../../registry/source-maps.ts";
import {
  debugIdBanner,
  finalDebugId,
  isWithin,
  jsFile,
  privateWrite,
  readSymbolManifest,
  sha256,
  verifySymbolFiles,
  type SymbolManifest,
} from "../../../scripts/lib/symbol-manifest.ts";
import { platformSource, symbolStage } from "../env.ts";
import { hasSourceMapDirective } from "../../../scripts/lib/symbol-comments.ts";
import { motionOriginalSource, packageMaps } from "./package-maps.ts";

const repository = resolve(import.meta.dirname, "../../..");
const stagedPackage = `.compose/node_modules/${MOTION_PACKAGE}/dist/`;

function debugIds(): Plugin {
  return {
    name: "od:debug-ids",
    apply: "build",
    outputOptions(options) {
      const ids = new Map<string, string>();
      const id = (chunk: Rolldown.RenderedChunk) => {
        const existing = ids.get(chunk.fileName);
        if (existing) return existing;
        const value = randomUUID();
        ids.set(chunk.fileName, value);
        return value;
      };
      return {
        ...options,
        postBanner: (chunk) => debugIdBanner(id(chunk)),
        postFooter: (chunk) => `//# debugId=${id(chunk)}`,
      };
    },
  };
}

function sourceRef() {
  if (platformSource) {
    if (!/^[a-f0-9]{40}$/.test(platformSource)) throw new Error("Invalid platform source ref");
    return platformSource;
  }
  if (!existsSync(join(repository, ".git"))) return null;
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

type MapJson = Omit<Rolldown.SourceMap, "toString" | "toUrl"> & { sourceRoot?: string };

function sanitizeMap(map: MapJson, path: string, mappedFiles: Set<string>) {
  const owners = new Set<string>();
  if (map.sourceRoot) throw new Error("Unexpected final sourceRoot");
  delete map.sourceRoot;
  map.sources = map.sources.map((source, index) => {
    if (source === null) return source;
    const absolute = resolve(dirname(path), source);
    const original = motionOriginalSource(absolute);
    if (original !== undefined) {
      owners.add(MOTION_PRODUCT);
      return `app:///${MOTION_PRODUCT}/${original}`;
    }
    if (isWithin(repository, absolute)) {
      const name = relative(repository, absolute);
      if (name.startsWith(stagedPackage)) {
        const file = name.slice(stagedPackage.length);
        if (mappedFiles.has(file)) throw new Error(`Unchained Motion package map: ${file}`);
        owners.add(MOTION_PRODUCT);
        return `app:///${MOTION_PRODUCT}/packages/motion/dist/${file}`;
      }
      owners.add(name.startsWith("node_modules/") ? "dependency" : "shell");
      return `app:///platform/${name}`;
    }
    owners.add("dependency");
    return `app:///external/${sha256(map.sourcesContent?.[index] ?? source)}/${basename(source)}`;
  });
  return owners.size > 1 ? "mixed" : ([...owners][0] ?? "generated");
}

function hasOriginalCode(
  chunk: Rolldown.OutputChunk,
  context: Rolldown.PluginContext,
  generatedFiles: Set<string>,
) {
  return Object.entries(chunk.modules).some(([id, module]) => {
    if (
      id.startsWith("\0") ||
      module.renderedLength === 0 ||
      !/\.[cm]?[jt]sx?$/.test(id) ||
      (generatedFiles.has(relative(repository, id).slice(stagedPackage.length)) &&
        relative(repository, id).startsWith(stagedPackage))
    )
      return false;
    const code = context.getModuleInfo(id)?.code;
    if (code == null) return true;
    return parseAst(code).body.some(
      (node) =>
        node.type !== "ImportDeclaration" &&
        node.type !== "ExportAllDeclaration" &&
        !(node.type === "ExportNamedDeclaration" && node.declaration === null),
    );
  });
}

function stageSymbols(
  product: SymbolManifest["release"]["product"],
  { source: motionSource, mappedFiles, generatedFiles }: ReturnType<typeof packageMaps>,
  stageDirectory?: string,
): Plugin {
  const buildId = randomUUID();
  let output: string;
  let stage: string;
  let write: boolean;
  return {
    name: "od:private-final-symbols",
    apply: "build",
    configResolved(config) {
      if (config.build.sourcemap !== "hidden")
        throw new Error("Final source maps require hidden mode");
      output = resolve(config.root, config.build.outDir);
      const explicitStage = stageDirectory ?? symbolStage;
      stage = explicitStage
        ? resolve(explicitStage)
        : join(repository, ".compose", `.symbols-${basename(output)}`, buildId);
      if (
        isWithin(output, stage) ||
        isWithin(stage, output) ||
        (config.publicDir && isWithin(config.publicDir, stage))
      )
        throw new Error("Symbol staging must be separate from public output");
      write = config.build.write;
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const manifest: SymbolManifest = {
          schema: 1,
          buildId,
          sources: { platform: sourceRef(), motion: motionSource },
          release: { product, digest: null, name: null, snapshotIds: [] },
          files: {},
        };
        if (write) {
          mkdirSync(dirname(stage), { recursive: true, mode: 0o700 });
          mkdirSync(stage, { mode: 0o700 });
        }
        for (const item of Object.values(bundle)) {
          if (!jsFile.test(item.fileName)) continue;
          const code = item.type === "chunk" ? item.code : Buffer.from(item.source).toString();
          const debugId = finalDebugId(code);
          if (!debugId || hasSourceMapDirective(code))
            this.error(`Missing or invalid final Debug ID: ${item.fileName}`);
          const mapFile = item.fileName + ".map";
          const asset = bundle[mapFile];
          const raw = asset?.type === "asset" ? Buffer.from(asset.source).toString() : undefined;
          const map = raw
            ? (JSON.parse(raw) as MapJson)
            : ({
                version: 3,
                file: basename(item.fileName),
                names: [],
                sources: [],
                sourcesContent: [],
                mappings: "",
              } as MapJson);
          if (
            map.version !== 3 ||
            !Array.isArray(map.sources) ||
            map.sources.some((source) => typeof source !== "string" || !source) ||
            typeof map.mappings !== "string" ||
            (map.sources.length > 0 &&
              (!/[^;]/.test(map.mappings) ||
                map.sourcesContent?.length !== map.sources.length ||
                map.sourcesContent.some((source) => typeof source !== "string")))
          )
            this.error(`Invalid final source map: ${item.fileName}`);
          if (item.type !== "chunk" && (!raw || !map.sources.length))
            this.error(`Missing final asset map: ${item.fileName}`);
          if (
            !map.sources.length &&
            item.type === "chunk" &&
            hasOriginalCode(item, this, generatedFiles)
          )
            this.error(`Missing original-code map: ${item.fileName}`);
          const owner = sanitizeMap(map, join(output, mapFile), mappedFiles);
          map.debugId = debugId;
          const content = JSON.stringify(map);
          manifest.files[item.fileName] = {
            debugId,
            jsSha256: sha256(code),
            mapSha256: sha256(content),
            owner,
            url: product === "shell" ? `/${item.fileName}` : null,
          };
          if (write) {
            privateWrite(stage, item.fileName, code);
            privateWrite(stage, mapFile, content);
          }
          delete bundle[mapFile];
        }
        for (const file of Object.keys(bundle)) {
          if (!SOURCE_MAP_PATH.test(file)) continue;
          if (file.endsWith(".css.map") && bundle[file.slice(0, -4)]) delete bundle[file];
          else this.error(`Unexpected map asset: ${file}`);
        }
        if (write) {
          if (SentryCli.getVersion() !== "2.58.6") this.error("Unexpected Sentry CLI version");
          execFileSync(SentryCli.getPath(), ["sourcemaps", "inject", stage], { stdio: "pipe" });
          verifySymbolFiles(stage, manifest);
          privateWrite(stage, "manifest.json", JSON.stringify(manifest, null, 2) + "\n");
        }
      },
    },
    writeBundle() {
      verifySymbolFiles(stage, readSymbolManifest(stage), output);
    },
  };
}

export function finalSymbols(
  product: SymbolManifest["release"]["product"] = "shell",
  stageDirectory?: string,
): Plugin[] {
  const maps = packageMaps();
  const { plugin } = maps;
  return [
    {
      name: "od:final-symbol-config",
      apply: "build",
      config: () => ({
        build: { sourcemap: "hidden" },
        worker: { plugins: () => [...(plugin ? [plugin] : []), debugIds()] },
      }),
    },
    ...(plugin ? [plugin] : []),
    debugIds(),
    stageSymbols(product, maps, stageDirectory),
  ];
}
