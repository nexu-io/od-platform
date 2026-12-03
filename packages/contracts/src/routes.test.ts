import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import motionManifest from "../examples/motion.open-design.json" with { type: "json" };
import schemaJson from "../schema/product-manifest.v1.json" with { type: "json" };
import { describeCapability, CAPABILITIES_V1 } from "./capabilities/catalog.ts";
import { validateManifest, type ProductManifest } from "./manifest.ts";
import { negotiate } from "./negotiate.ts";
import { productBinding } from "./product-binding.ts";
import {
  MOUNT_ENTRY_VERSIONS,
  matchRoute,
  mountableRoutes,
  routeBasePath,
  unknownEntryPoints,
} from "./routes.ts";

const schema: Record<string, unknown> = schemaJson;
const validateWithSchema = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const fullShell = {
  specVersion: "1",
  capabilities: CAPABILITIES_V1.map((definition) => describeCapability(definition)),
};

// Game's routes, from the architecture plan's example manifest: `/studios/game` overlaps
// Motion's `/studios/:studioId`.
const game = {
  specVersion: "1",
  name: "game",
  version: "0.9.0",
  od: {
    kind: "product",
    capabilities: ["session@1"],
    app: {
      routes: [
        { path: "/studios/game", expose: "./GameStudio", mount: "1" },
        { path: "/game", expose: "./GameStudio", mount: "1" },
      ],
    },
  },
} satisfies ProductManifest;

describe("the Motion example manifest (examples/motion.open-design.json)", () => {
  it("is valid for the TypeScript validator and the JSON Schema", () => {
    expect(validateManifest(motionManifest)).toEqual([]);
    expect(validateWithSchema(motionManifest)).toBe(true);
  });

  it("loads in a shell with every v1 capability, ignoring nothing", () => {
    const result = negotiate(motionManifest, fullShell);
    expect(result).toMatchObject({ load: true, ignoredFields: [], missingOptional: [] });
  });

  it("lists every path of Motion's 15 route ids as a mountable route", () => {
    const manifest = motionManifest as ProductManifest;
    expect(manifest.od.app?.routes).toHaveLength(33);
    expect(mountableRoutes(manifest)).toHaveLength(33);
  });
});

describe("matching a URL to a route (pending owner confirmation)", () => {
  const routes = [
    ...(motionManifest as ProductManifest).od.app!.routes!.map((route) => ({
      ...route,
      product: "motion",
    })),
    ...game.od.app.routes.map((route) => ({ ...route, product: "game" })),
  ];
  const owner = (pathname: string) => {
    const match = matchRoute(routes, pathname);
    return match && `${match.route.product} ${match.route.expose} ${match.basePath}`;
  };

  it("prefers the longer static prefix where products overlap under /studios", () => {
    expect(owner("/studios/game")).toBe("game ./GameStudio /studios/game");
    expect(owner("/studios/game/levels/3")).toBe("game ./GameStudio /studios/game");
    expect(owner("/studios/brand-film")).toBe("motion ./Skills /studios");
    expect(owner("/studios/brand-film/intro")).toBe("motion ./Skills /studios");
  });

  it("mounts each route with its static prefix as basePath", () => {
    expect(owner("/editor/p_123")).toBe("motion ./MotionEditor /editor");
    expect(owner("/design/projects/p_1")).toBe("motion ./DesignStudio /design/projects");
    expect(owner("/models/hub/flux")).toBe("motion ./Models /models/hub");
    expect(owner("/models/flux/pro")).toBe("motion ./Models /models");
    expect(owner("/explore/")).toBe("motion ./Explore /explore");
  });

  it("matches on segment boundaries and leaves unknown paths to the shell", () => {
    expect(owner("/motion-extra")).toBeNull();
    expect(owner("/settings/account")).toBeNull();
    expect(owner("/")).toBeNull();
  });

  it("derives the static prefix of a route path", () => {
    expect(routeBasePath("/motion")).toBe("/motion");
    expect(routeBasePath("/studios/:studioId/:scene")).toBe("/studios");
    expect(routeBasePath("/sound/:tab?")).toBe("/sound");
    expect(routeBasePath("/models/*")).toBe("/models");
    expect(routeBasePath("/*")).toBe("/");
    expect(routeBasePath("/")).toBe("/");
  });
});

describe("entry point versions", () => {
  const manifest = {
    ...game,
    od: {
      ...game.od,
      app: {
        routes: [
          { path: "/studios/game", expose: "./GameStudio", mount: "1" },
          { path: "/game", expose: "./GameStudioNext", mount: "99" },
        ],
      },
    },
  };

  it("knows mount version 1", () => {
    expect(MOUNT_ENTRY_VERSIONS).toEqual(["1"]);
  });

  it("lists only the routes with an unknown mount version, and mounts the others", () => {
    expect(unknownEntryPoints(manifest)).toEqual(["od.app.routes[1]"]);
    expect(mountableRoutes(manifest).map((route) => route.path)).toEqual(["/studios/game"]);
    expect(unknownEntryPoints({ od: { app: { routes: "x" } } })).toEqual([]);
    expect(unknownEntryPoints(null)).toEqual([]);
  });
});

describe("product binding (pending owner confirmation)", () => {
  it("reads the ids and the storage schema version from the manifest", () => {
    expect(productBinding(motionManifest as ProductManifest)).toEqual({
      product: "motion",
      apiPrefix: "/api/motion",
      trackingProduct: "motion",
      storageSchemaVersion: 1,
    });
    const legacy = { ...game, od: { ...game.od, tracking: { product: "game-web" } } };
    expect(
      productBinding({ ...legacy, od: { ...legacy.od, storage: { schemaVersion: 4 } } }),
    ).toEqual({
      product: "game",
      apiPrefix: "/api/game",
      trackingProduct: "game-web",
      storageSchemaVersion: 4,
    });
  });
});
