import Ajv from "ajv";
import {
  isProductManifest,
  productBinding,
  validateManifest,
  type ProductManifest,
} from "@opendesignai/contracts";
import { readFileSync } from "node:fs";

const namePattern = "^[a-z][a-z0-9-]{0,63}$";
const pathPattern = "^/(?:[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*(?:/[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*)*)?$";
const identity = { type: "string", pattern: namePattern };
const pathList = {
  type: "array",
  uniqueItems: true,
  items: { type: "string", pattern: pathPattern },
};
const repo = { type: "string", pattern: "^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$" };
const text = { type: "string", minLength: 1 };
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

const schema = object({
  name: identity,
  appId: identity,
  repo,
  owner: { type: "array", minItems: 1, uniqueItems: true, items: text },
  aliases: object({
    sourceProduct: identity,
    clientSource: identity,
    hostFamily: identity,
    od_origin: identity,
  }),
  tier: { enum: ["L0", "L1", "L2"] },
  pin: object({
    repo,
    commit: { type: "string", pattern: "^[a-f0-9]{40}$" },
    package: { type: "string", pattern: "^(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9._-]*$" },
    version: { type: "string", pattern: "^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$" },
    integrity: { type: "string", pattern: "^sha512-[A-Za-z0-9+/]{86}==$" },
  }),
  delivery: { enum: ["bundled", "import-map"] },
  env: {
    type: "object",
    propertyNames: identity,
    additionalProperties: object(
      {
        serviceUrl: text,
        features: {
          type: "object",
          propertyNames: { pattern: "^[A-Za-z][A-Za-z0-9._-]{0,63}$" },
          additionalProperties: { type: "boolean" },
        },
      },
      [],
    ),
  },
  session: object({ cookie: { type: "string", pattern: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$" } }, []),
  legacyRoutes: pathList,
  smoke: object({
    routes: { ...pathList, minItems: 1 },
    firstLoadBudget: object({ gzip: { type: "integer", minimum: 1 } }),
  }),
  kase: object({ suite: text }, []),
});
export type Tier = "L0" | "L1" | "L2";
export interface Registration {
  name: string;
  appId: string;
  repo: string;
  owner: string[];
  aliases: Record<"sourceProduct" | "clientSource" | "hostFamily" | "od_origin", string>;
  tier: Tier;
  pin: { repo: string; commit: string; package: string; version: string; integrity: string };
  delivery: "bundled" | "import-map";
  env: Record<string, { serviceUrl?: string; features?: Record<string, boolean> }>;
  session: { cookie?: string };
  legacyRoutes: string[];
  smoke: { routes: string[]; firstLoadBudget: { gzip: number } };
  kase: { suite?: string };
}

const validate = new Ajv({ allErrors: true }).compile<Registration>(schema);
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    throw new Error("could not read valid JSON: " + file);
  }
}

export function readRegistration(file: string): Registration {
  const value = readJson(file);
  if (!validate(value))
    throw new Error(
      `product schema: ${validate.errors?.map(({ instancePath, message }) => `${instancePath}: ${message}`).join("; ")}`,
    );
  if (value.pin.repo !== value.repo) throw new Error("pin.repo must match repo");
  for (const [environment, entry] of Object.entries(value.env)) {
    if (entry.serviceUrl === undefined) continue;
    const url = URL.parse(entry.serviceUrl);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error(
        `env.${environment}.serviceUrl must be an HTTP(S) URL without credentials, query or fragment`,
      );
  }
  validateRoutes(value.name, value.smoke.routes);
  return value;
}

export function readManifest(file: string): ProductManifest {
  const manifest = readJson(file);
  if (!isProductManifest(manifest))
    throw new Error(
      `manifest schema: ${validateManifest(manifest)
        .map(({ path }) => path)
        .join(", ")}`,
    );
  if (!manifest.od.app?.mount) throw new Error("manifest schema: a mount entry is required");
  return manifest;
}

const levels = {
  L0: [],
  L1: ["session@1", "i18n@1", "chrome@1", "tracking@1"],
  L2: ["billing@1", "storage@1", "projects@1"],
} as const;

export function checkTier(manifest: ProductManifest, tier: Tier): void {
  const required = tier === "L0" ? [] : tier === "L1" ? levels.L1 : [...levels.L1, ...levels.L2];
  const declared = new Set<string>([
    ...manifest.od.capabilities,
    ...(manifest.od.optionalCapabilities ?? []),
  ]);
  const missing = required.filter((capability) => !declared.has(capability));
  if (missing.length) throw new Error(`tier ${tier}: missing capabilities ${missing.join(", ")}`);
}

export function validateRoutes(name: string, routes: string[]): void {
  const pattern = new RegExp(pathPattern);
  if (
    !routes.length ||
    new Set(routes).size !== routes.length ||
    routes.some(
      (path) => !pattern.test(path) || (path !== `/${name}` && !path.startsWith(`/${name}/`)),
    )
  )
    throw new Error("routes must be unique literal paths inside the product base path");
}

export function matchRegistration(manifest: ProductManifest, product: Registration): void {
  if (product.name !== manifest.name || product.pin.version !== manifest.version)
    throw new Error("registration name/version must match the manifest");
  if (productBinding(manifest).trackingProduct !== product.aliases.sourceProduct)
    throw new Error("manifest tracking product must match aliases.sourceProduct");
  checkTier(manifest, product.tier);
  const routes = productBinding(manifest).nav.map(({ href }) => href);
  if (routes.some((route) => !product.smoke.routes.includes(route)))
    throw new Error("smoke.routes must cover every manifest navigation path");
}
