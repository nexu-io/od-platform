import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import gameManifest from "../smoke/external-product/game.open-design.json" with { type: "json" };
import motionManifest from "../examples/motion.open-design.json" with { type: "json" };
import schemaJson from "../schema/product-manifest.v1.json" with { type: "json" };
import { describeCapability, CAPABILITIES_V1 } from "./capabilities/catalog.ts";
import { validateManifest, type ProductManifest } from "./manifest.ts";
import { createFakeHost } from "./testing/fake-host.ts";
import { negotiate } from "./negotiate.ts";
import {
  isProductRoute,
  productApiPrefix,
  productBasePath,
  productBinding,
  resolveProductPath,
} from "./product-binding.ts";

const schema: Record<string, unknown> = schemaJson;
const validateWithSchema = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const fullShell = {
  specVersion: "1",
  capabilities: CAPABILITIES_V1.map((definition) => describeCapability(definition)),
};

// Game, from the architecture plan's example manifest, rewritten for one mount point.
const game = {
  specVersion: "1",
  name: "game",
  version: "0.9.0",
  od: {
    kind: "product",
    capabilities: ["session@1"],
    app: { mount: { expose: "./GameStudio", version: "1" } },
  },
} satisfies ProductManifest;

describe("the Motion example manifest (examples/motion.open-design.json)", () => {
  it("is valid for the TypeScript validator and the JSON Schema", () => {
    expect(validateManifest(motionManifest)).toEqual([]);
    expect(validateWithSchema(motionManifest)).toBe(true);
  });

  it("uses the short id and keeps the display name in title", () => {
    expect(motionManifest.name).toBe("motion");
    expect(motionManifest.title).toBe("OpenMotion");
  });

  it("loads in a shell with every v1 capability, ignoring nothing", () => {
    const result = negotiate(motionManifest, fullShell);
    expect(result).toMatchObject({ load: true, ignoredFields: [], missingOptional: [] });
  });

  it("declares one mount entry and navigation relative to /motion", () => {
    const manifest = motionManifest as ProductManifest;
    expect(manifest.od.app?.mount).toEqual({ expose: "./App", version: "1" });
    expect(productBinding(manifest).nav).toEqual([
      {
        href: "/motion",
        label: "Motion Studio",
        label_i18n: { "zh-CN": "Motion 工作室", ja: "モーションスタジオ" },
      },
      { href: "/motion/skills", label: "Skills" },
      { href: "/motion/brand-kit", label: "Brand Kit" },
    ]);
  });
});

describe("the Game hosted fixture manifest", () => {
  it("passes both manifest validators and negotiates without new capabilities", () => {
    expect(validateManifest(gameManifest)).toEqual([]);
    expect(validateWithSchema(gameManifest)).toBe(true);
    expect(negotiate(gameManifest, fullShell)).toMatchObject({
      load: true,
      ignoredFields: [],
      missingOptional: [],
    });
    expect(productBinding(gameManifest as ProductManifest)).toMatchObject({
      product: "game",
      apiPrefix: "/api/game",
      trackingProduct: "opengame",
      storageSchemaVersion: 1,
    });
  });
});

describe("product binding", () => {
  it("derives every id and path from the manifest name", () => {
    expect(productBinding(motionManifest as ProductManifest)).toEqual({
      product: "motion",
      basePath: "/motion",
      apiPrefix: "/api/motion",
      trackingProduct: "motion",
      storageSchemaVersion: 1,
      nav: [
        {
          href: "/motion",
          label: "Motion Studio",
          label_i18n: { "zh-CN": "Motion 工作室", ja: "モーションスタジオ" },
        },
        { href: "/motion/skills", label: "Skills" },
        { href: "/motion/brand-kit", label: "Brand Kit" },
      ],
    });
  });

  it("lets od.tracking.product override only the analytics product", () => {
    const legacy = {
      ...game,
      od: { ...game.od, tracking: { product: "game-web" }, storage: { schemaVersion: 4 } },
    };
    expect(productBinding(legacy)).toEqual({
      product: "game",
      basePath: "/studios/game",
      apiPrefix: "/api/game",
      trackingProduct: "game-web",
      storageSchemaVersion: 4,
      nav: [],
    });
  });

  it("carries label_i18n into the resolved navigation, as a copy", () => {
    const labels = { "zh-CN": "技能" };
    const manifest = {
      ...game,
      od: {
        ...game.od,
        app: {
          mount: { expose: "./App", version: "1" },
          nav: [{ path: "/skills", label: "Skills", label_i18n: labels }],
        },
      },
    };
    const [link] = productBinding(manifest).nav;
    expect(link).toEqual({
      href: "/studios/game/skills",
      label: "Skills",
      label_i18n: { "zh-CN": "技能" },
    });
    expect(link?.label_i18n).not.toBe(labels);
  });

  it("gives Game one exact nested basename in both real and fake hosts", () => {
    const base = productBasePath("game");
    expect(base).toBe("/studios/game");
    expect(createFakeHost({ product: "game" }).context().basePath).toBe(base);
    expect(resolveProductPath(base, "/")).toBe(base);
    expect(isProductRoute("game", base + "/editor/id")).toBe(true);
    for (const path of ["/game/app", "/studios/gamemaker", "/Studios/game"])
      expect(isProductRoute("game", path)).toBe(false);
  });
  it("formats base paths, API prefixes and paths inside a product", () => {
    expect(productBasePath("motion")).toBe("/motion");
    expect(productApiPrefix("game")).toBe("/api/game");
    expect(resolveProductPath("/motion", "/")).toBe("/motion");
    expect(resolveProductPath("/motion", "/models/hub")).toBe("/motion/models/hub");
  });
});
