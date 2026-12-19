import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { productBasePath, RESERVED_PRODUCT_NAMES } from "@opendesignai/contracts";
import {
  isRegistryLink,
  parseRegistry,
  publishRegistry,
  validateRegistry,
  type GatewayRegistry,
} from "./registry.ts";

/** Whether the gateway refuses `link` next to a product served at `serviceUrl`. */
const refused = (serviceUrl: string, link: string) =>
  validateRegistry({ products: [{ name: "motion", serviceUrl }], links: { docs: link } }).length >
  0;

describe("validateRegistry", () => {
  it.each(["../../../registry/products.json", "../../../e2e/registry.json"])(
    "accepts the registry file %s",
    (file) => {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(validateRegistry(JSON.parse(text))).toEqual([]);
    },
  );

  it("accepts products with features, home and links", () => {
    expect(
      validateRegistry({
        products: [
          { name: "motion", serviceUrl: "https://motion.internal", features: { diskless: true } },
          { name: "game" },
        ],
        home: "/motion/explore",
        links: { mcpSetup: "/motion/mcp-setup", pricing: "https://open-design.ai/pricing" },
      }),
    ).toEqual([]);
  });

  it.each([[null], [["session"]], ["session"]])(
    "requires a shared session cookie map, got %j",
    (value) => {
      expect(validateRegistry({ products: [], sharedSessionCookies: value })).toEqual([
        "sharedSessionCookies must be an object",
      ]);
    },
  );

  it("requires product IDs and cookie names in the shared session cookie map", () => {
    expect(
      validateRegistry({
        products: [],
        sharedSessionCookies: { "Bad key": "valid", alpha: "name=value", beta: false },
      }),
    ).toEqual([
      'sharedSessionCookies key "Bad key" must be a product name',
      "sharedSessionCookies.alpha must be a cookie name",
      "sharedSessionCookies.beta must be a cookie name",
    ]);
  });

  it("accepts a distinct isolated cookie namespace", () => {
    expect(
      validateRegistry({
        products: [],
        sharedSessionCookies: { motion: "om_session" },
        isolatedSessionCookiePrefixes: { game: "game_" },
      }),
    ).toEqual([]);
  });

  it.each([
    [[], {}, "must be an object"],
    [{ game: "game" }, {}, "must be a cookie name prefix"],
    [{ game: "_" }, {}, "must be a cookie name prefix"],
    [{ game: "__Host-game_" }, {}, "must be a cookie name prefix"],
    [{ game: "__Secure-" }, {}, "must be a cookie name prefix"],
    [{ games: "game_" }, {}, "outside legacy API segments"],
    [{ game: "od_" }, {}, "conflicts with the preview cookie"],
    [{ game: "game_", other: "game_" }, {}, "overlaps the cookie prefix"],
    [{ "Bad key": "game_" }, {}, "requires a product name"],
    [{ game: "om_" }, { motion: "om_session" }, "conflicts with sharedSessionCookies"],
    [{ game: "game_" }, { game: "another_session" }, "conflicts with sharedSessionCookies"],
    [{ game: "game_", other: "game_other_" }, {}, "overlaps the cookie prefix"],
  ])("rejects incompatible isolated cookie configuration %j", (prefixes, shared, problem) => {
    expect(
      validateRegistry({
        products: [],
        sharedSessionCookies: shared,
        isolatedSessionCookiePrefixes: prefixes,
      }).join("\n"),
    ).toContain(problem);
  });

  it.each([
    [{ services: [] }, "services must be an object"],
    [{ services: { auth: "//upstream.invalid" } }, "services.auth"],
    [{ services: { auth: "https://upstream.invalid" } }, "services.auth"],
    [{ services: { auth: "/auth?query=1" } }, "services.auth"],
    [{ services: { auth: "/auth#fragment" } }, "services.auth"],
    [{ telemetry: [] }, "telemetry must be an object"],
    [{ telemetry: { navigationSampleRate: 2 } }, "telemetry.navigationSampleRate"],
    [{ telemetry: { sentry: { dsn: "https://telemetry.invalid/123" } } }, "telemetry.sentry.dsn"],
    [{ telemetry: { sentry: { tracesSampleRate: 2 } } }, "telemetry.sentry.tracesSampleRate"],
    [{ telemetry: { sentry: { privateField: "example" } } }, "telemetry.sentry.privateField"],
  ])("rejects malformed public settings %j", (settings, problem) => {
    expect(() => parseRegistry(JSON.stringify({ products: [], ...settings }))).toThrow(problem);
  });

  it.each([null, 42, "", "zh-HK", "EN", "unsupported"])(
    "rejects a default locale without a shell catalog: %j",
    (defaultLocale) => {
      expect(validateRegistry({ products: [], defaultLocale })).toEqual([
        "defaultLocale must be a supported shell locale",
      ]);
    },
  );

  it("publishes the default locale with the shell settings", () => {
    const file = parseRegistry(JSON.stringify({ products: [], defaultLocale: "pt-BR" }));
    expect(publishRegistry(file)).toEqual({ products: [], defaultLocale: "pt-BR" });
  });

  it("loads valid runtime settings from a registry file", () => {
    const settings = {
      products: [],
      services: { auth: "/auth", product: "/motion-api/" },
      telemetry: { sentry: { dsn: "https://example@telemetry.invalid/123", tracesSampleRate: 0 } },
    };
    expect(parseRegistry(JSON.stringify(settings))).toEqual(settings);
  });

  it("lists every problem", () => {
    expect(
      validateRegistry({
        products: [
          { name: "Motion", serviceUrl: "ftp://x" },
          { name: "game", features: { arcade: "yes", "": true } },
          { name: "game" },
          "motion",
        ],
        home: "https://open-design.ai",
        links: { "mcp-setup": "//evil.example" },
      }),
    ).toEqual([
      "products[0].name must be a product name (a manifest `name`)",
      "products[0].serviceUrl must be an http: or https: URL",
      "products[1].features.arcade must be a boolean",
      'products[1].features: key "" must match ^[A-Za-z][A-Za-z0-9._-]{0,63}$',
      "products[2].name game is listed more than once",
      "products[3] must be an object",
      "home must be an in-app path such as /<product>/<page>",
      'links: key "mcp-setup" must match ^[a-z][A-Za-z0-9]{0,63}$',
      "links.mcp-setup must be an in-app path or an https: URL",
    ]);
    expect(validateRegistry([])).toEqual([
      "the registry must be an object with a `products` array",
    ]);
  });

  it("reserves the names of the gateway's and the shell's own top-level paths", () => {
    expect([...RESERVED_PRODUCT_NAMES.keys()]).toEqual([
      "__od",
      "api",
      "healthz",
      "assets",
      "settings",
      "shell",
      "common",
      "auth",
      "mcp",
      "motion-api",
    ]);
    const products = [...RESERVED_PRODUCT_NAMES.keys()].map((name) => ({ name }));
    expect(validateRegistry({ products })).toEqual([
      "products[0].name must be a product name (a manifest `name`)",
      "products[1].name api is reserved: the gateway's /api/<product>/* routes",
      "products[2].name healthz is reserved: the gateway's /healthz",
      "products[3].name assets is reserved: the shell's built files, /assets/*",
      "products[4].name settings is reserved: the shell's settings pages, /settings/*",
      "products[5].name shell is reserved: the shell's event and message namespace",
      "products[6].name common is reserved: the platform's common message namespace",
      "products[7].name auth is reserved: the gateway's pass-through of /auth/* during the migration",
      "products[8].name mcp is reserved: the gateway's pass-through of /mcp/* during the migration",
      "products[9].name motion-api is reserved: the gateway's pass-through of /motion-api/* during the migration",
    ]);
    // Enabled or not: a disabled entry is one service URL away from being served.
    expect(
      validateRegistry({ products: [{ name: "api", serviceUrl: "http://api.internal" }] }),
    ).toHaveLength(1);
    expect(validateRegistry({ products: [{ name: "apis" }, { name: "shell-tools" }] })).toEqual([]);
  });

  it("refuses motion-api, a prefix it passes through during the migration, as a product name", () => {
    // A valid product name (^[a-z][a-z0-9-]*$): only the reserved list stops it.
    expect(
      validateRegistry({
        products: [{ name: "motion-api", serviceUrl: "http://motion-api.internal" }],
      }),
    ).toEqual([
      "products[0].name motion-api is reserved: the gateway's pass-through of /motion-api/* during the migration",
    ]);
    expect(() =>
      parseRegistry('{"products":[{"name":"motion-api","serviceUrl":"http://m.internal"}]}'),
    ).toThrow(/products\[0\]\.name motion-api is reserved/);
    expect(validateRegistry({ products: [{ name: "motion" }, { name: "motion-apis" }] })).toEqual(
      [],
    );
  });

  it.each([{ name: "projects" }, { name: "projects", serviceUrl: "https://projects.example" }])(
    "reserves legacy API segments in the registry for %j",
    (product) => {
      expect(validateRegistry({ products: [product] })).toEqual([
        "products[0].name projects is reserved for Motion's legacy API",
      ]);
    },
  );

  it("refuses a home or link that leads to a product's service", () => {
    expect(
      validateRegistry({
        products: [
          { name: "motion", serviceUrl: "https://motion.internal" },
          { name: "game", serviceUrl: "http://game.internal:3000/base" },
          { name: "draft" },
        ],
        home: "https://motion.internal/explore",
        links: {
          docs: "https://motion.internal:443/docs",
          levels: "https://game.internal:3000/levels",
          other: "https://game.internal:3001/levels",
          pricing: "https://open-design.ai/pricing",
          setup: "/motion/mcp-setup",
        },
      }),
    ).toEqual([
      "home must be an in-app path such as /<product>/<page>",
      "home must not lead to the service of products[0] (motion): the registry's home is public",
      "links.docs must not lead to the service of products[0] (motion): links are public",
      "links.levels must not lead to the service of products[1] (game): links are public",
    ]);
  });

  it("compares host name and port with a service's, not the scheme, and ignores a trailing dot", () => {
    // Another scheme: the same host and port.
    expect(refused("http://game.internal:3000", "https://game.internal:3000/levels")).toBe(true);
    expect(refused("http://motion.internal", "https://motion.internal/docs")).toBe(true);
    expect(refused("http://motion.internal:443", "https://motion.internal/docs")).toBe(true);
    // A trailing dot on either side.
    expect(refused("https://motion.internal", "https://motion.internal./docs")).toBe(true);
    expect(refused("https://motion.internal.", "https://motion.internal/docs")).toBe(true);
    expect(refused("https://motion.internal", "https://MOTION.internal.:443/docs")).toBe(true);
    // userinfo and IPv6 as before.
    expect(refused("https://motion.internal", "https://user:pw@motion.internal/docs")).toBe(true);
    expect(refused("http://[::1]:3000", "https://[0:0:0:0:0:0:0:1]:3000/docs")).toBe(true);
    // Another host or another port is another server.
    expect(refused("https://motion.internal", "https://motion.internal:8443/docs")).toBe(false);
    expect(refused("http://game.internal:3000", "https://game.internal/levels")).toBe(false);
    expect(refused("https://motion.internal", "https://docs.motion.internal/")).toBe(false);
    expect(refused("http://[::1]:3000", "https://[::2]:3000/docs")).toBe(false);
  });

  it("accepts a service URL with a path, which the gateway keeps as a prefix", () => {
    for (const serviceUrl of ["http://motion:3000", "http://motion:3000/", "http://lb/motion/"]) {
      expect(validateRegistry({ products: [{ name: "motion", serviceUrl }] })).toEqual([]);
    }
  });

  it("refuses a service URL with a query or a fragment, which forwarding would drop", () => {
    for (const serviceUrl of [
      "http://motion:3000/?token=1",
      "http://motion:3000/base#x",
      "http://m/?",
    ]) {
      expect(validateRegistry({ products: [{ name: "motion", serviceUrl }] })).toEqual([
        "products[0].serviceUrl must have no query or fragment: the gateway forwards the request's own",
      ]);
    }
  });

  it.each(["fixture@", ":fixture@", "fixture:fixture@"])(
    "refuses userinfo in a service URL",
    (userinfo) => {
      const value = {
        products: [{ name: "motion", serviceUrl: `https://${userinfo}motion.internal/base` }],
      };
      expect(validateRegistry(value)).toEqual([
        "products[0].serviceUrl must have no username or password",
      ]);
      expect(() => parseRegistry(JSON.stringify(value))).toThrow(
        /must have no username or password/,
      );
    },
  );

  it("throws on an invalid file instead of serving part of it", () => {
    expect(() => parseRegistry('{"products":[{"name":"x","features":{"a":1}}]}')).toThrow(
      /products\[0\]\.features\.a must be a boolean/,
    );
    expect(parseRegistry('{"products":[]}')).toEqual({ products: [] });
  });
});

describe("publishRegistry", () => {
  it("adds the shell's home and links to the contract's public registry", () => {
    expect(
      publishRegistry({
        products: [
          { name: "motion", serviceUrl: "http://motion:3000", features: { diskless: true } },
          { name: "game", features: { arcade: true } },
        ],
        home: "/motion/explore",
        links: { mcpSetup: "/motion/mcp-setup" },
      }),
    ).toEqual({
      products: [{ name: "motion", features: { diskless: true } }],
      home: "/motion/explore",
      links: { mcpSetup: "/motion/mcp-setup" },
    });
  });

  it("copies an allowlist of home and links, so nothing else in the file reaches the browser", () => {
    // A file edited by hand, not checked by validateRegistry().
    const careless = {
      products: [{ name: "motion", serviceUrl: "http://motion:3000" }],
      home: "/motion/explore",
      links: {
        mcpSetup: "/motion/mcp-setup",
        pricing: "https://open-design.ai/pricing",
        internal: { serviceUrl: "http://x" },
        plain: "http://motion.internal:3000",
        protocolRelative: "//evil.example",
      },
    } as unknown as GatewayRegistry;
    const published = publishRegistry(careless);
    expect(published).toEqual({
      products: [{ name: "motion" }],
      home: "/motion/explore",
      links: { mcpSetup: "/motion/mcp-setup", pricing: "https://open-design.ai/pricing" },
    });
    expect(JSON.stringify(published)).not.toContain("http://");
  });

  it("leaves out a home that is not an in-app path and an empty or malformed link map", () => {
    for (const links of [null, {}, ["/motion"], { bad: "javascript:x" }]) {
      const sparse = {
        products: [{ name: "a", serviceUrl: "http://a" }],
        home: "http://motion.internal:3000/explore",
        links,
      } as unknown as GatewayRegistry;
      expect(publishRegistry(sparse)).toEqual({ products: [{ name: "a" }] });
    }
  });
});

describe("isRegistryLink", () => {
  it("accepts in-app paths and https URLs only", () => {
    expect(isRegistryLink("/motion/mcp-setup")).toBe(true);
    expect(isRegistryLink("https://open-design.ai/pricing")).toBe(true);
    for (const value of [
      "//evil.example",
      "/\\evil.example",
      "http://x",
      "https:///x",
      "javascript:x",
      1,
    ]) {
      expect(isRegistryLink(value)).toBe(false);
    }
  });
});

it("refuses every Game fixture marker when the registry opts into Game release delivery", () => {
  const game = { name: "game", serviceUrl: "http://game.example" };
  const registry = { appDelivery: ["game"], products: [game] };
  expect(validateRegistry(registry)).toEqual([]);
  for (const override of [
    { links: { gameTestFixture: productBasePath("game") } },
    { products: [{ ...game, features: { platformGameFixture: true } }] },
    { products: [{ ...game, serviceUrl: "https://game-fixture.invalid:4173" }] },
    { products: [{ ...game, serviceUrl: "http://GAME-fixture.invalid.:4173" }] },
  ])
    expect(validateRegistry({ ...registry, ...override })).toContain(
      "Game appDelivery requires removal of the Game fixture settings",
    );
});

it("publishes only validated sidebar routes and options", () => {
  const sidebar = { frames: ["design"], items: { designStudio: "/design" }, tasks: true };
  const config = { products: [{ name: "design", serviceUrl: "https://design.internal" }], sidebar };
  expect(validateRegistry(config)).toEqual([]);
  const extended = { ...sidebar, privateValue: "omit" };
  expect(publishRegistry({ ...config, sidebar: extended }).sidebar).toEqual(sidebar);
  for (const items of [
    { other: "/design" },
    { designStudio: "//other" },
    { designStudio: "/design/../outside" },
    { designStudio: "/design?key=value" },
    { designStudio: "/design/%2e%2e/outside" },
  ]) {
    expect(validateRegistry({ ...config, sidebar: { ...sidebar, items } })).toContainEqual(
      expect.stringContaining("sidebar"),
    );
  }
});
