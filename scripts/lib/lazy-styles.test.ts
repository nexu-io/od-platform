import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { body, writeJson } from "./motion-release-fixture.ts";
import { artifactFiles, buildMotionArtifact } from "./motion-artifact.ts";
import { tempDirectory } from "./temp-directory.ts";

async function pack(root: string, css?: string, extra?: string) {
  const build = join(root, "build");
  const release = join(root, "release");
  await mkdir(join(build, ".vite"), { recursive: true });
  await mkdir(join(build, "assets"));
  await writeJson(join(build, ".vite/game.json"), {
    manifest: { ...body.manifest, name: "game" },
    shared: body.shared,
  });
  await writeJson(join(build, ".vite/manifest.json"), {
    app: { file: "App.js", isEntry: true, imports: ["shared"], dynamicImports: ["chat"] },
    shared: { file: "shared.js", css: ["entry.css"] },
    chat: { file: "assets/chat.js", imports: ["shared", "panel"], dynamicImports: ["app"] },
    panel: { file: "assets/panel.js", css: ["entry.css", "lazy.css", "lazy.css"] },
  });
  for (const file of ["App.js", "entry.css", "shared.js", "assets/chat.js", "assets/panel.js"])
    await writeFile(join(build, file), "");
  if (css) await writeFile(join(build, "lazy.css"), css);
  if (extra) await writeFile(join(build, extra), ".global{color:red}");
  await buildMotionArtifact(build, release, body.source, "game");
  return release;
}

it("keeps deferred dependencies out of the entry graph and hashes the final modules", async () => {
  using temp = tempDirectory("lazy-graph-");
  const root = await pack(
    temp.path,
    ':where([data-od-product="game"]) .panel {color:red} @keyframes game-bounce {to{opacity:1}}',
  );
  const files = join(root, "files");
  const release = JSON.parse(await readFile(join(root, "release.json"), "utf8"));
  expect(Object.keys(release.files)).toEqual(Object.keys(await artifactFiles(files)));
  expect(release).toMatchObject({
    entryStyles: ["entry.css"],
    routes: { default: { styles: ["entry.css"], modules: ["App.js", "shared.js"] } },
    files: await artifactFiles(files),
  });
  expect(await readFile(join(files, "assets/panel.js"), "utf8")).toContain(
    'import "./../lazy.css.js";',
  );
  expect(await readFile(join(files, "lazy.css.js"), "utf8")).toContain(
    'new URL("lazy.css", import.meta.url)',
  );
});

it.each([
  [undefined, "Missing lazy stylesheet"],
  ['[data-od-product="other"] .x {color:red}', "anchored"],
  [':where([data-od-product="game"], .elsewhere) {color:red}', "anchored"],
  ['[data-od-product="game"] + .x {color:red}', "anchored"],
  ["@keyframes foreign {to{opacity:1}}", "@keyframes"],
  ['@property --other-color {syntax:"*";inherits:false}', "@property"],
] as const)("rejects invalid lazy CSS %s", async (css, reason) => {
  using temp = tempDirectory("lazy-css-");
  await expect(pack(temp.path, css)).rejects.toThrow(reason);
});

it.each(["entry.css", "orphan.css"])("validates non-lazy styles in %s", async (file) => {
  using temp = tempDirectory("all-css-");
  await expect(pack(temp.path, "[data-od-product=game] .valid {color:red}", file)).rejects.toThrow(
    "anchored to game in " + file,
  );
});
