import { describe, expect, it } from "vitest";
import * as contracts from "./index.ts";
import {
  CAPABILITIES_V1,
  describeCapability,
  enabledProducts,
  isBasePath,
  isInAppPath,
  isJsonSerializable,
  parseEventTopic,
  toPublicRegistry,
  type ProductRegistry,
} from "./index.ts";

describe("registry", () => {
  const registry: ProductRegistry = {
    products: [{ name: "motion", serviceUrl: "http://motion:3000" }, { name: "game" }],
  };

  it("enables only products that have a service URL", () => {
    expect(enabledProducts(registry).map((product) => product.name)).toEqual(["motion"]);
  });

  it("never exposes service URLs to the browser", () => {
    expect(toPublicRegistry(registry)).toEqual({ products: [{ name: "motion" }] });
  });
});

describe("capability catalog v1", () => {
  it("defines the nine v1 capabilities", () => {
    expect(CAPABILITIES_V1.map((definition) => definition.id)).toEqual([
      "session@1",
      "billing@1",
      "tracking@1",
      "i18n@1",
      "storage@1",
      "projects@1",
      "chrome@1",
      "events@1",
      "models@1",
    ]);
  });

  it("describes a definition the way a host offers it", () => {
    expect(describeCapability(CAPABILITIES_V1[0]!, "degraded")).toMatchObject({
      name: "session",
      version: "1.0.0",
      status: "degraded",
    });
  });

  it("exposes the host bridge helpers from the main entry", () => {
    expect(typeof contracts.createHostBridge).toBe("function");
    expect(typeof contracts.negotiate).toBe("function");
    expect(contracts.HOST_ERROR_CODES).toContain("UNSUPPORTED");
  });
});

describe("small helpers", () => {
  it("accepts JSON data only", () => {
    expect(isJsonSerializable({ a: [1, "x", null, { b: false }] })).toBe(true);
    expect(isJsonSerializable(Object.create(null))).toBe(true);
    expect(isJsonSerializable([undefined])).toBe(false);
    expect(isJsonSerializable(new Map())).toBe(false);
    expect(isJsonSerializable(Symbol("x"))).toBe(false);
    expect(isJsonSerializable(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("parses event topics by namespace", () => {
    expect(parseEventTopic("motion:agents-changed")).toEqual({
      namespace: "motion",
      name: "agents-changed",
    });
    expect(parseEventTopic("agents-changed")).toBeNull();
    expect(parseEventTopic("Motion:x")).toBeNull();
  });

  it("checks base paths", () => {
    expect(isBasePath("/")).toBe(true);
    expect(isBasePath("/motion")).toBe(true);
    expect(isBasePath("/studios/motion")).toBe(true);
    expect(isBasePath("/motion/")).toBe(false);
    expect(isBasePath("motion")).toBe(false);
  });

  it("accepts in-app paths only", () => {
    const inside = [
      "/",
      "/explore",
      "/explore/",
      "/editor/p_1?tab=a#top",
      "/a/b.c/%2F",
      "/javascript:x",
    ];
    const outside = [
      "",
      "explore",
      "//evil.example/x",
      "/\\evil.example",
      "/foo\\bar",
      "https://evil.example",
      "javascript:alert(1)",
      "/a//b",
      "/a/../..//evil.example",
      "/./x",
      "/a b",
      "/a\tb",
      "/\n/evil.example",
      "/a\u0000",
      "/a\u2028",
      "/a\u007f",
    ];
    expect(inside.filter((path) => !isInAppPath(path))).toEqual([]);
    expect(outside.filter((path) => isInAppPath(path))).toEqual([]);
    expect(isInAppPath(42)).toBe(false);
  });
});
