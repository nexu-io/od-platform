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
  { name: "react", url: facade },
  { name: "react", url: dependency },
  { name: "react-dom/client", url: facade },
  { name: "react-router", url: unused },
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

function preloads(path: string, extra = ["shared.js", "view.js"], app = "motion") {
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
    { release, host: host(hints) },
    { products: [{ name: app }] },
    new URL(path, "https://shell.invalid"),
    null,
    app,
    path.split("/")[1],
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

it("rejects hints outside the host graph or request budget", () => {
  for (const invalid of [
    [{ name: "unknown", url: facade }],
    [{ name: "react", url: "/assets/other-12345678.js" }],
    Array.from({ length: MAX_MOTION_HOST_HINTS + 1 }, () => hints[0]),
  ]) {
    expect(() => host(invalid)).toThrow("Invalid Motion host startup hints");
  }
});
