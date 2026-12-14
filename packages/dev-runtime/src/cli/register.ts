import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { GAME_PRODUCT, gamePageTarget } from "../../../../registry/game-routing.ts";
import type { RedirectTable } from "../../../../registry/shell-routes.ts";
import { MOTION_PACKAGE, MOTION_PRODUCT } from "../../../../registry/motion-delivery.ts";
import { join, dirname } from "node:path";
import {
  RESERVED_PRODUCT_NAMES,
  isPlainObject,
  isProductName,
  productBasePath,
  type ProductRegistry,
} from "@opendesignai/contracts";
import {
  readJson,
  readManifest,
  readRegistration,
  matchRegistration,
  type Registration,
} from "./product.ts";

const outputFile = "compose/apps.generated.json";
const trackingOwners = new Map([
  ["openmotion", MOTION_PRODUCT],
  ["opengame", GAME_PRODUCT],
]);
type Claims = { owner: string | null; path: string }[];

function normalized(path: string) {
  return path.toLowerCase().replace(/\/+$/, "") || "/";
}

function contains(prefix: string, path: string) {
  return prefix === "/" || prefix === path || path.startsWith(prefix + "/");
}

function overlaps(a: string, b: string) {
  const left = normalized(a);
  const right = normalized(b);
  return contains(left, right) || contains(right, left);
}

function checkRedirects(sections: RedirectTable["sections"], product: Registration, base: string) {
  const claims = [];
  for (const section of sections) {
    if (section.unlessEnabled === product.name) continue;
    const sources = [
      ...section.rules.map(({ from }) => ({ source: from, bookmark: undefined })),
      ...Object.entries(section.productBookmarks ?? {}).map(([source, bookmark]) => ({
        source,
        bookmark,
      })),
    ];
    const own = section.product === product.name;
    for (const { source, bookmark } of sources) {
      if (source === "/") continue;
      const literal = source.split(/\/[:*]/u, 1)[0] || "/";
      const prefix = normalized(literal);
      claims.push({ source, prefix, own, owner: section.product });
      // A literal nested mount takes precedence over a less specific legacy pattern.
      const fallback = literal !== source && normalized(base).startsWith(prefix + "/");
      const suffix = source.slice(base.length);
      const retained =
        product.name === GAME_PRODUCT &&
        section.product === MOTION_PRODUCT &&
        section.whenEnabled === product.name &&
        source.startsWith(base + "/") &&
        /^\/[\w~-]+$/u.test(suffix) &&
        !gamePageTarget(source, base) &&
        bookmark === "/game" + suffix;
      if (!own && !fallback && !retained && overlaps(prefix, base))
        throw new Error(`path conflict: ${base} overlaps ${source} (${section.product})`);
    }
  }
  const owned = claims.filter(({ own, prefix }) => own && prefix !== "/");
  for (const path of product.legacyRoutes) {
    const covered = owned.some(({ prefix }) => contains(prefix, normalized(path)));
    const conflict = claims.find(({ own, prefix }) => !(own && covered) && overlaps(prefix, path));
    if (conflict)
      throw new Error(`path conflict: ${path} overlaps ${conflict.source} (${conflict.owner})`);
  }
}

function claim(claims: Claims, owner: string, path: string) {
  const other = claims.find((entry) => entry.owner !== owner && overlaps(entry.path, path));
  if (other) throw new Error(`path conflict: ${path} overlaps ${other.path} (${other.owner})`);
  claims.push({ owner, path });
}

function loadProducts(root: string): Registration[] {
  const dir = join(root, "products");
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("products must be a real directory");
  const entries = readdirSync(dir, { withFileTypes: true });
  if (entries.some((entry) => entry.isSymbolicLink()))
    throw new Error("symlinks are not allowed under products");
  return entries
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const path = join(dir, name, "product.json");
      if (!lstatSync(path).isFile()) throw new Error("product.json must be a regular file");
      const product = readRegistration(path);
      if (name !== product.name) throw new Error("product directory must match name");
      return product;
    })
    .toSorted((a, b) => a.name.localeCompare(b.name, "en"));
}

function reserved(root: string) {
  const claims: Claims = [...RESERVED_PRODUCT_NAMES.keys()].map((name) => ({
    owner: null,
    path: `/${name}`,
  }));
  for (const path of ["/readyz", "/install.md", "/oauth", "/connect", "/mcp-ui", "/.well-known"])
    claims.push({ owner: null, path });
  const ids = new Set(claims.map(({ path }) => path.slice(1)));
  const cookies = new Set<string>();
  for (const file of [
    "registry/products.json",
    "compose/registry.motion.json",
    "deploy/registry.local.json",
  ]) {
    const registry = readJson(join(root, file)) as ProductRegistry & {
      services?: Record<string, string>;
      sharedSessionCookies?: Record<string, string>;
    };
    if (
      !Array.isArray(registry.products) ||
      !registry.products.every((entry) => isPlainObject(entry) && isProductName(entry.name))
    )
      throw new Error("invalid platform registry");
    for (const path of Object.values(registry.services ?? {})) claims.push({ owner: null, path });
    for (const cookie of Object.values(registry.sharedSessionCookies ?? {})) cookies.add(cookie);
    for (const { name } of registry.products) {
      claims.push({ owner: null, path: productBasePath(name) });
      ids.add(name);
    }
  }
  const { sections } = readJson(join(root, "registry/redirects.json")) as RedirectTable;
  const migration = readJson(join(root, "registry/migration.json")) as {
    prefixes: string[];
    paths: string[];
    legacyApiSegments: string[];
  };
  for (const path of [
    ...migration.prefixes,
    ...migration.paths,
    ...migration.legacyApiSegments.map((segment) => `/${segment}`),
  ])
    claims.push({ owner: null, path });
  return { claims, ids, cookies, sections };
}

function generate(root: string, products: Registration[]) {
  const { claims, ids, cookies, sections } = reserved(root);
  const index = readJson(join(root, "registry/contract-index.json")) as {
    producers: Record<string, unknown>;
  };
  const packages = new Set([
    MOTION_PACKAGE,
    "@opendesignai/shell",
    "@opendesignai/gateway",
    ...Object.keys(index.producers),
  ]);
  const names = new Set<string>();
  const owners = new Map([...ids].map((id) => [id, null as string | null]));
  for (const { product } of sections) {
    if (!owners.has(product)) owners.set(product, product);
  }
  for (const product of products) {
    if (names.has(product.name)) throw new Error(`name conflict: ${product.name}`);
    if (ids.has(product.appId) || trackingOwners.has(product.appId))
      throw new Error(`appId conflict: ${product.appId}`);
    if (packages.has(product.pin.package))
      throw new Error(`package conflict: ${product.pin.package}`);
    const { sourceProduct, ...aliases } = product.aliases;
    const identities = [product.name, product.appId, ...Object.values(aliases)];
    const reservedAlias = identities.find((id) => trackingOwners.has(id));
    if (reservedAlias) throw new Error(`identity conflict: ${reservedAlias}`);
    const sourceOwner = trackingOwners.get(sourceProduct);
    if (sourceOwner && sourceOwner !== product.name)
      throw new Error(`identity conflict: ${sourceProduct}`);
    for (const value of [...identities, sourceProduct]) {
      if (owners.has(value) && owners.get(value) !== product.name)
        throw new Error(`identity conflict: ${value}`);
      owners.set(value, product.name);
    }
    if (product.session.cookie) {
      if (cookies.has(product.session.cookie)) throw new Error("session cookie conflict");
      cookies.add(product.session.cookie);
    }
    names.add(product.name);
    ids.add(product.appId);
    packages.add(product.pin.package);
    const base = productBasePath(product.name);
    checkRedirects(sections, product, base);
    for (const path of [base, ...product.legacyRoutes]) claim(claims, product.name, path);
  }
  const env = [...new Set(products.flatMap((product) => Object.keys(product.env)))].toSorted();
  const registries = Object.fromEntries(
    env.map((environment) => {
      const registry = {
        products: products.map(({ name, env: config }) => ({ name, ...config[environment] })),
        sharedSessionCookies: Object.fromEntries(
          products.flatMap(({ name, session }) => (session.cookie ? [[name, session.cookie]] : [])),
        ),
      };
      return [environment, registry];
    }),
  );
  return {
    registries,
    apps: Object.fromEntries(
      products.map(({ name, appId, aliases: mapping }) => [name, { appId, ...mapping }]),
    ),
    localComposition: products
      .filter(({ env: config }) => config.local?.serviceUrl)
      .map(({ name, pin, delivery }) => ({ name, pin, delivery })),
  };
}

export function generateRegistration(root: string) {
  return generate(root, loadProducts(root));
}

export function registrationDraft(root: string, manifestPath?: string) {
  const products = loadProducts(root);
  const previous = generate(root, products);
  const file = join(root, outputFile);
  if (!isDeepStrictEqual(readJson(file), previous))
    throw new Error(`generation drift: regenerate ${outputFile} from products before registration`);
  if (manifestPath === undefined) return { path: outputFile, generated: previous };
  const manifest = readManifest(manifestPath);
  const registrationPath = join(dirname(manifestPath), "product.json");
  const candidate = readRegistration(registrationPath);
  matchRegistration(manifest, candidate);
  const existing = products.find(({ name }) => name === candidate.name);
  if (
    existing &&
    realpathSync(registrationPath) !==
      realpathSync(join(root, "products", candidate.name, "product.json"))
  )
    throw new Error(`name conflict: ${candidate.name}`);
  const generated = generate(
    root,
    existing
      ? products
      : [...products, candidate].toSorted((a, b) => a.name.localeCompare(b.name, "en")),
  );
  return {
    schema: "pass",
    conflicts: "pass",
    product: candidate.name,
    path: outputFile,
    before: previous,
    after: generated,
  };
}
