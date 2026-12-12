import { expect, it } from "vitest";
import {
  MAX_MOTION_HOST_HINTS,
  motionReleaseBase,
  sharedSpecifiers,
} from "../../../registry/motion-delivery.ts";
import { motionDocumentHead } from "./motion-document.ts";
import { digest, readMotionHost, type MotionRelease } from "./motion-metadata.ts";

const facade = "/assets/shared-12345678.js";
const dependency = "/assets/dependency-ABCDEFGH.js";
const unused = "/assets/unused-12345678.js";
const hints = [
  { names: ["react"], url: facade },
  { names: ["react-router", "react"], url: dependency },
  { names: ["react-dom/client"], url: facade },
  { names: ["react-router"], url: unused },
];

function host(startup: unknown) {
  const offer = { specVersion: "1", capabilities: [] };
  const body = {
    schema: 1,
    files: { [facade]: digest("shared"), [dependency]: digest("dep"), [unused]: digest("unused") },
    offers: { connected: offer, standalone: offer },
    imports: Object.fromEntries(
      sharedSpecifiers.map((name) => [
        name,
        { url: name === "react-router" ? unused : facade, version: "19.2.0" },
      ]),
    ),
    startup,
  };
  return readMotionHost({ ...body, fingerprint: digest(JSON.stringify(body)) });
}

function preloads(
  path: string,
  extra = ["shared.js", "view.js"],
  app = "motion",
  graph = host(hints),
) {
  const entry = "App.js";
  const route = (view: string[], dependencies: string[]) => ({
    modules: [entry, ...view, ...dependencies],
    preload: [entry, ...view],
    styles: [],
  });
  const release: MotionRelease = {
    schema: 1,
    version: "a".repeat(64),
    source: "b".repeat(40),
    manifest: {
      specVersion: "1",
      name: app,
      version: "1.0.0",
      od: { kind: "product", capabilities: [] },
    },
    entry,
    entryStyles: [],
    routes: {
      default: route([], []),
      explore: route(["Explore.js"], extra),
      editor: route(["Editor.js"], ["core.js"]),
    },
    shared: { react: "^19.0.0", "react-dom/client": "^19.0.0" },
    files: {},
  };
  const head = motionDocumentHead(
    { release, host: graph },
    { products: [{ name: app }], home: "/motion/explore" },
    new URL(path, "https://shell.invalid"),
    null,
    app,
    path.split("/")[1] || app,
  );
  if (!head || head === "mismatch") throw new Error("Missing document head");
  const base = motionReleaseBase(release.version, app);
  return head.preload.map((href) => (href.startsWith(base) ? href.slice(base.length) : href));
}

it("hints only declared host imports and keeps each view on its own route", () => {
  expect(preloads("/motion/explore")).toEqual([
    "App.js",
    "Explore.js",
    facade,
    dependency,
    "shared.js",
    "view.js",
  ]);
  expect(preloads("/motion")).toEqual(preloads("/motion/explore"));
  expect(preloads("/")).toEqual(preloads("/motion/explore"));
  expect(preloads("/motion/editor/project")).toEqual(["App.js", "Editor.js", facade, dependency]);
  expect(preloads("/motion/other")).toEqual(["App.js"]);
  expect(preloads("/game/explore", [], "game")).toEqual(["App.js"]);
  expect(preloads("/settings")).toEqual([]);
});

it("skips extra Explore modules when the graph exceeds the hint budget", () => {
  expect(preloads("/motion/explore", ["1.js", "2.js", "3.js"])).toEqual([
    "App.js",
    "Explore.js",
    facade,
    dependency,
  ]);
});

it("preserves old host behavior and binds the hint list to its fingerprint", () => {
  const legacy = host(undefined);
  expect(preloads("/motion/explore", ["extra.js"], "motion", legacy)).toEqual([
    "App.js",
    "Explore.js",
  ]);
  expect(preloads("/motion/editor", [], "motion", legacy)).toEqual(["App.js", "Editor.js"]);
  expect(() => readMotionHost({ ...legacy, startup: hints })).toThrow(
    "Invalid Motion host fingerprint",
  );
});

it("rejects hints outside the host graph or request budget", () => {
  for (const invalid of [
    null,
    {},
    [null],
    [{ names: [], url: facade }],
    [{ names: ["unknown"], url: facade }],
    [{ names: ["react"], url: "/assets/other-12345678.js" }],
    Array.from({ length: MAX_MOTION_HOST_HINTS + 1 }, () => hints[0]),
  ]) {
    expect(() => host(invalid)).toThrow("Invalid Motion host startup hints");
  }
});
