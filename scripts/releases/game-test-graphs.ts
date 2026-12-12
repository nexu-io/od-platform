import { hash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";

export const gameFixtures = [
  {
    label: "N-1",
    version: "1.0.0",
    graph: "24b6d485ba9e6f19923ebf164bab20a40f51a0d600101ab93dab529ae7d6eec8",
    descriptor: "d38283b7a354d518329d6919b98fd0bb7a813a001d477f8c0ea53468c732321f",
  },
  {
    label: "N",
    version: "1.1.0",
    graph: "5336e04b5153203f9ec5dbe2d7737a983a4c3440edfd388b700d620b507ede9d",
    descriptor: "2374c9b308cd2e987881274d5e37630de81c09044398d4d3bb503a2a2526f26d",
  },
] as const;

export async function buildGameFixtures(root: string) {
  await mkdir(root);
  for (const { label, version, graph, descriptor } of gameFixtures) {
    const dir = join(root, label);
    await mkdir(join(dir, "files"), { recursive: true });
    const entry = "App.js";
    const module = `import {createElement} from "react";
import {createRoot} from "react-dom/client";
export function mount(el) {
  const root = createRoot(el);
  root.render(createElement("main", {"data-testid":"test-game-release","data-release":"${label}"}, "Test-only Game release fixture " + "${label}"));
  return {unmount: () => root.unmount()};
}
`;
    const file = join(dir, "files", entry);
    await writeFile(file, module, { flag: "wx" });
    const route = { modules: [entry], styles: [], preload: [entry] };
    const body = {
      schema: 1,
      source: "70756eb3b16e13cb1e1aff6bd851344cccd2171c",
      manifest: {
        specVersion: "1",
        name: GAME_PRODUCT,
        title: "Test-only Game pointer fixture",
        version,
        od: {
          kind: "product",
          capabilities: ["chrome@1"],
          app: { mount: { expose: "./App", version: "1" } },
        },
      },
      entry,
      entryStyles: [],
      shared: { react: "^19.0.0", "react-dom/client": "^19.0.0" },
      routes: { default: route, explore: route, editor: route },
      files: { [entry]: fileSha256(file) },
    };
    const release = { ...body, version: hash("sha256", JSON.stringify(body)) };
    const path = join(dir, "release.json");
    await writeFile(path, JSON.stringify(release) + "\n", { flag: "wx" });
    if (release.version !== graph || fileSha256(path) !== descriptor)
      throw new Error(`Rebuilt Game ${label} differs from the pinned Test graph`);
  }
}

if (import.meta.main) {
  const [out] = process.argv.slice(2);
  if (!out) throw new Error("Specify a new Test fixture output directory");
  await buildGameFixtures(out);
}
