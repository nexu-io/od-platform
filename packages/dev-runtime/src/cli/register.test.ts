import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { productBasePath } from "@opendesignai/contracts";
import { generateRegistration, registrationDraft } from "./register.ts";

let root: string;
function write(path: string, data: unknown) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
  return file;
}
function product(name: string) {
  const repo = "fixture/" + name;
  return {
    name,
    repo,
    appId: name + "-cloud",
    owner: ["fixture"],
    aliases: { sourceProduct: name, clientSource: name, hostFamily: name, od_origin: name },
    tier: "L0",
    pin: {
      repo,
      commit: "a".repeat(40),
      package: name,
      version: "1.0.0",
      integrity: "sha512-" + "a".repeat(86) + "==",
    },
    delivery: "import-map",
    env: {},
    session: {},
    legacyRoutes: [],
    smoke: {
      routes: [productBasePath(name)],
      firstLoadBudget: { gzip: 10000 },
    },
    kase: {},
  };
}
const game = product("game");
const manifest = {
  specVersion: "1",
  name: "game",
  title: "Game",
  version: "1.0.0",
  od: { kind: "product", capabilities: [], app: { mount: { expose: "./App", version: "1" } } },
};
const sections = [
  { product: "motion", rules: [{ from: "/studios/:studioId", to: "/motion/studios/:studioId" }] },
  {
    product: "motion",
    unlessEnabled: "game",
    rules: [{ from: "/studios/game/*", to: "/motion/studios/game/*" }],
  },
  {
    product: "game",
    rules: [
      { from: "/game/*", to: "/studios/game/*" },
      { from: "/studios/game/old", to: "/studios/game" },
    ],
  },
];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "od-mount-"));
  for (const path of [
    "registry/products.json",
    "compose/registry.motion.json",
    "deploy/registry.local.json",
  ])
    write(path, { products: [] });
  write("registry/contract-index.json", { producers: {} });
  write("registry/migration.json", { paths: [], prefixes: [], legacyApiSegments: [] });
  write("registry/redirects.json", { sections });
  write("compose/apps.generated.json", generateRegistration(root));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function draft(data: object) {
  write("candidate/product.json", data);
  return registrationDraft(root, write("candidate/open-design.json", manifest));
}

it("admits the bound subtree alongside its own redirects and the generic studio fallback only once", () => {
  expect(draft(game)).toMatchObject({ after: { apps: { game: { appId: game.appId } } } });
  write("products/game/product.json", game);
  write("compose/apps.generated.json", generateRegistration(root));
  expect(() => draft(game)).toThrow("name conflict");
});

it("reserves other studio IDs, services, product names and explicit foreign claims", () => {
  for (const path of [
    "/studios",
    "/studios/other",
    "/studios/gamemaker",
    "/STUDIOS/Other",
    "/settings",
  ])
    expect(() => draft({ ...game, legacyRoutes: [path] })).toThrow("path conflict");
  write("registry/redirects.json", {
    sections: [
      ...sections,
      { product: "other", rules: [{ from: "/studios/game/editor", to: "/other" }] },
    ],
  });
  expect(() => draft(game)).toThrow("path conflict");
  write("registry/redirects.json", { sections });
  write("registry/products.json", { products: [], services: { api: "/studios/game/api" } });
  expect(() => draft(game)).toThrow("path conflict");
  write("registry/products.json", { products: [{ name: "game" }] });
  expect(() => draft(game)).toThrow("identity conflict");
});

it("rejects duplicate App IDs, alias collisions and unrelated products claiming a redirect owner's name", () => {
  const alpha = product("alpha");
  write("products/alpha/product.json", alpha);
  write("compose/apps.generated.json", generateRegistration(root));
  expect(() => draft({ ...game, appId: alpha.appId })).toThrow("appId conflict");
  expect(draft({ ...game, aliases: { ...game.aliases, od_origin: "opengame" } })).toMatchObject({
    after: { apps: { game: { od_origin: "opengame" } } },
  });
  for (const od_origin of ["alpha", "motion", "openmotion", "api"])
    expect(() => draft({ ...game, aliases: { ...game.aliases, od_origin } })).toThrow(
      "identity conflict",
    );
  write("products/alpha/product.json", {
    ...alpha,
    aliases: { ...alpha.aliases, hostFamily: "game" },
  });
  expect(() => generateRegistration(root)).toThrow("identity conflict");
});

it.each([
  ["game", "opengame"],
  ["motion", "openmotion"],
])("allows %s to reuse %s only for its own registration", (name, id) => {
  const owner = product(name);
  const alpha = product("alpha");
  write(`products/${name}/product.json`, {
    ...owner,
    appId: id,
    aliases: { ...owner.aliases, sourceProduct: id, od_origin: id },
  });
  expect(generateRegistration(root).apps[name]).toMatchObject({
    appId: id,
    sourceProduct: id,
    od_origin: id,
  });
  write("products/alpha/product.json", { ...alpha, aliases: { ...alpha.aliases, od_origin: id } });
  expect(() => generateRegistration(root)).toThrow(`identity conflict: ${id}`);
});

it("keeps historical tracking IDs exclusive to their source product", () => {
  const alpha = product("alpha");
  const aliases = { ...game.aliases, sourceProduct: "opengame" };
  write("products/game/product.json", { ...game, aliases });
  expect(generateRegistration(root).apps.game?.sourceProduct).toBe(aliases.sourceProduct);
  write("registry/products.json", { products: [{ name: aliases.sourceProduct }] });
  expect(() => generateRegistration(root)).toThrow("identity conflict");
  write("registry/products.json", { products: [] });
  write("products/alpha/product.json", {
    ...alpha,
    aliases: { ...alpha.aliases, sourceProduct: aliases.sourceProduct },
  });
  expect(() => generateRegistration(root)).toThrow("identity conflict");
  write("products/alpha/product.json", { ...alpha, appId: aliases.sourceProduct });
  expect(() => generateRegistration(root)).toThrow("appId conflict");
});

it("accepts the owner's exact paths and descendants across case and trailing slashes", () => {
  const owner = {
    product: game.name,
    rules: [
      { from: "/Game/*", to: "/studios/game/*" },
      { from: "/game/app/", to: "/studios/game" },
      { from: "/legacy/Play/", to: "/studios/game" },
    ],
  };
  write("registry/redirects.json", { sections: [owner] });
  for (const path of ["/game", "/GAME/app", "/game/App/editor", "/legacy/play", "/Legacy/PLAY/42"])
    expect(draft({ ...game, legacyRoutes: [path] })).toMatchObject({ conflicts: "pass" });
  for (const path of ["/", "/legacy"])
    expect(() => draft({ ...game, legacyRoutes: [path] })).toThrow("path conflict");
  write("registry/redirects.json", {
    sections: [owner, { product: "alpha", rules: [{ from: "/game/app/", to: "/alpha" }] }],
  });
  expect(() => draft({ ...game, legacyRoutes: ["/GAME/App/42"] })).toThrow("path conflict");
  expect(draft({ ...game, legacyRoutes: ["/game/application"] })).toMatchObject({
    conflicts: "pass",
  });
});

it("reserves foreign trailing-slash prefixes for mounts and service claims", () => {
  write("registry/redirects.json", {
    sections: [{ product: "other", rules: [{ from: "/STUDIOS/", to: "/other" }] }],
  });
  expect(() => draft(game)).toThrow("path conflict");
  write("registry/redirects.json", { sections });
  write("registry/products.json", { products: [], services: { api: "/reserved/" } });
  expect(() => draft({ ...game, legacyRoutes: ["/Reserved/child"] })).toThrow("path conflict");
});

it("uses all of the owner's sections without hiding a foreign source or losing its spelling", () => {
  const own = [
    {
      product: "game",
      whenEnabled: "motion",
      rules: [{ from: "/game/app/", to: "/studios/game" }],
    },
    { product: "game", rules: [{ from: "/Game/*", to: "/studios/game/*" }] },
  ];
  const candidate = { ...game, legacyRoutes: ["/game"] };
  write("registry/redirects.json", { sections: own });
  expect(draft(candidate)).toMatchObject({ conflicts: "pass" });
  write("registry/redirects.json", {
    sections: [
      ...own,
      { product: "other", rules: [{ from: "/GaMe/Other/:id", to: "/other/:id" }] },
    ],
  });
  expect(() => draft(candidate)).toThrow("overlaps /GaMe/Other/:id (other)");
});

it("only exempts gated literal Motion bookmarks from the Game mount check", () => {
  const retained = {
    product: "motion",
    whenEnabled: "game",
    rules: [],
    productBookmarks: { "/studios/game/shorts": "/game/shorts" },
  };
  write("registry/redirects.json", { sections: [retained] });
  expect(draft(game)).toMatchObject({ conflicts: "pass" });
  expect(() => draft({ ...game, legacyRoutes: ["/studios/game/shorts"] })).toThrow("path conflict");
  for (const section of [
    { ...retained, product: "other" },
    { ...retained, whenEnabled: "other" },
    { ...retained, rules: [{ from: "/studios/game/shorts", to: "/motion/shorts" }] },
    ...["", "/editor", "/app", "/explore", "/play", "/*", "/:path", "/shorts/child"].map(
      (suffix) => ({
        ...retained,
        productBookmarks: { ["/studios/game" + suffix]: "/game" + suffix },
      }),
    ),
    { ...retained, productBookmarks: { "/studios/game/shorts": "/other" } },
  ]) {
    write("registry/redirects.json", { sections: [section] });
    expect(() => draft(game)).toThrow("path conflict");
  }
});
