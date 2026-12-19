import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import sources from "../../../registry/test-app-builds.json" with { type: "json" };

const [root, stage] = process.argv.slice(2);
if (!root || !stage) throw new Error("Expected the product parent and a private staging directory");

const checkout = (name: "game" | "motion") => resolve(root, basename(sources[name].repository));
const products = [];
for (const name of ["game", "motion"] as const) {
  const repo = checkout(name);
  const source = join(repo, "packages", name);
  const target = join(stage, "node_modules/@opendesignai", name);
  console.log("Building local " + name);
  await mkdir(target, { recursive: true });
  for (const file of ["open-design.json", "package.json"]) {
    await copyFile(join(source, file), join(target, file));
  }
  process.chdir(repo);
  const manifest = pathToFileURL(join(source, "package.json")).href;
  const vite: typeof import("vite") = await import(import.meta.resolve("vite", manifest));
  await vite.build({
    configFile: join(source, "vite.config.ts"),
    envDir: false,
    logLevel: "error",
    build: { outDir: join(target, "dist"), emptyOutDir: false },
  });
  products.push("@opendesignai/" + name);
}

console.log("Composing local shell");
await writeFile(join(stage, "products.json"), JSON.stringify({ products }));
process.chdir(resolve(import.meta.dirname, "../../../apps/shell"));
await build({
  base: "/__od/shell/",
  envDir: false,
  logLevel: "error",
  build: { outDir: join(stage, "shell"), emptyOutDir: false },
});

const motion = pathToFileURL(join(checkout("motion"), "package.json")).href;
const runtime = await import(import.meta.resolve("@hyperframes/core/runtime-script", motion));
await writeFile(join(stage, "shell/local-runtime.js"), runtime.getHyperframeRuntimeScript());
await cp(
  join(checkout("motion"), "packages/design-system/providers"),
  join(stage, "shell/design-system/providers"),
  { recursive: true },
);
