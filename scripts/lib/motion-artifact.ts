import { fileSha256 } from "./gateway-inventory.ts";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  digest,
  readMotionHost,
  readMotionRelease,
  type MotionRelease,
} from "../../apps/gateway/src/motion-metadata.ts";
import { readJson, releaseFileRequest } from "../../apps/gateway/src/motion-store.ts";
import testApps from "../../registry/test-app-builds.json" with { type: "json" };
import {
  SHARED_BUILD_FILE,
  MOTION_PRODUCT,
  isReleaseFile,
  APP_RELEASE_METADATA_LIMIT,
  motionReleaseBase,
} from "../../registry/motion-delivery.ts";
import { stylesheetModule } from "./stylesheet-module.ts";
import { assertPublicTree } from "./public-tree.ts";

interface Chunk {
  file: string;
  isEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
}

export async function artifactFiles(root: string): Promise<Record<string, string>> {
  assertPublicTree(root);
  const files = Object.create(null) as Record<string, string>;
  const walk = async (dir: string) => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const file = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !entry.name.startsWith(".")) await walk(file);
      else if (entry.isFile() && isReleaseFile(file))
        files[file] = digest(await readFile(join(root, file)));
      else if (!(dir === "" && entry.isDirectory() && entry.name === ".vite")) {
        throw new Error(`Invalid Motion artifact file: ${file}`);
      }
    }
  };
  await walk("");
  return sortedFiles(files);
}

function sortedFiles(files: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : Number(a > b))),
  );
}

export async function checkedHost(shell: string, scope: "Production" | "Staging") {
  assertPublicTree(shell);
  const host = readMotionHost(JSON.parse(await readFile(join(shell, SHARED_BUILD_FILE), "utf8")));
  for (const [url, hash] of Object.entries(host.files)) {
    if (fileSha256(join(shell, url.slice(1))) !== hash)
      throw new Error(`${scope} host asset does not match metadata: ${url}`);
  }
  return host;
}

export function validateArchiveBuild(
  release: MotionRelease,
  size: number,
  scope: "Production" | "Test" = "Test",
) {
  if (size > APP_RELEASE_METADATA_LIMIT) throw new Error(`Oversized ${scope} App metadata`);
  const name = release.manifest.name;
  const base = motionReleaseBase(release.version, name);
  for (const file of Object.keys(release.files)) {
    // The gateway MIME table treats TypeScript declarations as MPEG transport streams.
    if (/\.d\.[cm]?ts$/iu.test(file) || !releaseFileRequest(base + file, name))
      throw new Error(`Unsupported ${scope} App asset: ${file}`);
  }
}

export async function buildMotionArtifact(
  build: string,
  target: string,
  source: string,
  app: string = MOTION_PRODUCT,
  environment?: string,
) {
  const chunks = (await readJson(join(build, ".vite/manifest.json"))) as Record<string, Chunk>;
  const { shared, manifest } = (await readJson(join(build, ".vite", app + ".json"))) as {
    shared: unknown;
    manifest: unknown;
  };
  const entry = Object.values(chunks).find((chunk) => chunk.isEntry);
  if (!entry) throw new Error("Motion build is missing its module entry");
  const explore = app === MOTION_PRODUCT ? findChunk(chunks, "ExploreStudios") : undefined;
  const editor = app === MOTION_PRODUCT ? findChunk(chunks, "MotionStudioHost") : undefined;
  const makeRoute = (view?: Chunk) => {
    const dependencies = new Set([entry, ...(view ? [view] : [])]);
    const styles = new Set<string>();
    for (const chunk of dependencies) {
      for (const stylesheet of chunk.css ?? []) styles.add(stylesheet);
      for (const imported of chunk.imports ?? []) {
        const dependency = chunks[imported];
        if (!dependency) throw new Error(`Missing Motion chunk: ${imported}`);
        dependencies.add(dependency);
      }
    }
    const preload = [entry.file];
    const firstImport = entry.imports?.[0];
    const first = firstImport ? chunks[firstImport] : undefined;
    if (first && entry.imports?.length === 1 && first.file !== view?.file) preload.push(first.file);
    if (view) preload.push(view.file);
    return {
      modules: [...dependencies].map(({ file }) => file),
      styles: [...styles],
      preload,
    };
  };
  const base = makeRoute();
  const hashes = await artifactFiles(build);
  const generated = await lazyStyles(build, app, hashes, chunks, entry, base.styles);
  for (const [file, code] of generated) hashes[file] = digest(code);
  const body = {
    schema: 1,
    source,
    manifest,
    entry: entry.file,
    entryStyles: base.styles,
    shared,
    routes: { default: base, explore: makeRoute(explore), editor: makeRoute(editor) },
    files: generated.size ? sortedFiles(hashes) : hashes,
  };
  const release = readMotionRelease({ ...body, version: digest(JSON.stringify(body)) }, app);
  const metadata = JSON.stringify(release, null, 2) + "\n";
  if (Object.hasOwn(testApps, app) && (app !== MOTION_PRODUCT || environment === "test"))
    validateArchiveBuild(release, Buffer.byteLength(metadata));
  await mkdir(target);
  const files = join(target, "files");
  await mkdir(files);
  for (const file of Object.keys(release.files)) {
    const path = join(files, file);
    await mkdir(join(path, ".."), { recursive: true });
    const code = generated.get(file);
    if (code !== undefined) await writeFile(path, code, { flag: "wx" });
    else await cp(join(build, file), path, { errorOnExist: true, force: false });
  }
  await writeFile(join(target, "release.json"), metadata, {
    flag: "wx",
  });
  return release.version;
}

function findChunk(chunks: Record<string, Chunk>, name: string): Chunk | undefined {
  return Object.values(chunks).find(({ file }) => file.split("/").at(-1)?.startsWith(`${name}-`));
}

async function lazyStyles(
  build: string,
  app: string,
  files: Record<string, string>,
  chunks: Record<string, Chunk>,
  entry: Chunk,
  initial: string[],
) {
  const generated = new Map<string, string>();
  // Motion already checks and preloads CSS in its Vite build, and its symbol receipts pin the JS bytes.
  if (app === MOTION_PRODUCT) return generated;
  const { assertProductCss } = await import("../../apps/shell/vite/product-css.ts");
  for (const file of Object.keys(files)) {
    if (/\.css$/i.test(file)) assertProductCss(file, await readFile(join(build, file)), app);
  }
  const reachable = new Set([entry]);
  for (const chunk of reachable) {
    for (const key of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
      if (!Object.hasOwn(chunks, key)) throw new Error(`Missing product chunk: ${key}`);
      reachable.add(chunks[key]!);
    }
    const imports = new Set<string>();
    for (const style of chunk.css ?? []) {
      if (initial.includes(style)) continue;
      if (!Object.hasOwn(files, style) || !style.endsWith(".css"))
        throw new Error(`Missing lazy stylesheet: ${style}`);
      const helper = style + ".js";
      if (!generated.has(helper)) {
        if (Object.hasOwn(files, helper)) throw new Error(`Duplicate release file: ${helper}`);
        generated.set(helper, stylesheetModule(posix.basename(style)));
      }
      imports.add(
        `import ${JSON.stringify("./" + posix.relative(posix.dirname(chunk.file), helper))};`,
      );
    }
    if (!imports.size) continue;
    if (
      !Object.hasOwn(files, chunk.file) ||
      !chunk.file.endsWith(".js") ||
      generated.has(chunk.file)
    )
      throw new Error(`Invalid lazy module: ${chunk.file}`);
    const code = await readFile(join(build, chunk.file), "utf8");
    generated.set(chunk.file, code + "\n" + [...imports].join("\n") + "\n");
  }
  return generated;
}
