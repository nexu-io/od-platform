import {
  isInAppPath,
  isProductName,
  isRegistryLink,
  type ProductRegistry,
} from "@open-design/contracts";

const LINK_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
const FEATURE_KEY = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

/**
 * Names no product may have (contract §1.4): a product lives at `/<name>`, so its name must not
 * be the first segment of a URL the gateway or the shell answers itself, or a namespace the
 * platform keeps. `__od` cannot pass as a product name anyway; it is listed to keep the list
 * complete.
 */
export const RESERVED_PRODUCT_NAMES: ReadonlyMap<string, string> = new Map([
  ["__od", "the gateway's /__od/registry"],
  ["api", "the gateway's /api/<product>/* routes"],
  ["healthz", "the gateway's /healthz"],
  ["assets", "the shell's built files, /assets/*"],
  ["settings", "the shell's settings pages, /settings/*"],
  ["shell", "the shell's event and message namespace"],
  ["common", "the platform's common message namespace"],
]);

/**
 * Checks a registry file (`registry/products.json`) before the gateway serves it. The gateway
 * refuses to start on a bad file instead of publishing part of it; every problem is listed.
 */
export function validateRegistry(value: unknown): string[] {
  if (!isObject(value) || !Array.isArray(value.products)) {
    return ["the registry must be an object with a `products` array"];
  }
  const problems: string[] = [];
  const names = new Set<string>();
  /** Where the services are (`serviceHosts`), with the entry of each: never to be published. */
  const services = new Map<string, string>();
  value.products.forEach((entry: unknown, index) => {
    const at = `products[${index}]`;
    if (!isObject(entry)) {
      problems.push(`${at} must be an object`);
      return;
    }
    const reserved =
      typeof entry.name === "string" ? RESERVED_PRODUCT_NAMES.get(entry.name) : undefined;
    if (typeof entry.name !== "string" || !isProductName(entry.name)) {
      problems.push(`${at}.name must be a product name (a manifest \`name\`)`);
    } else if (reserved) {
      problems.push(`${at}.name ${entry.name} is reserved: ${reserved}`);
    } else if (names.has(entry.name)) {
      problems.push(`${at}.name ${entry.name} is listed more than once`);
    } else {
      names.add(entry.name);
    }
    if ("serviceUrl" in entry && !isServiceUrl(entry.serviceUrl)) {
      problems.push(`${at}.serviceUrl must be an http: or https: URL`);
    } else if (typeof entry.serviceUrl === "string") {
      for (const host of serviceHosts(new URL(entry.serviceUrl))) {
        if (!services.has(host)) services.set(host, `${at} (${String(entry.name)})`);
      }
    }
    if ("features" in entry)
      problems.push(
        ...checkMap(entry.features, `${at}.features`, FEATURE_KEY, isBoolean, "a boolean"),
      );
  });
  if ("home" in value && !isInAppPath(value.home)) {
    problems.push("home must be an in-app path such as /<product>/<page>");
  }
  const service = serviceAt(value.home, services);
  if (service) {
    problems.push(`home must not lead to the service of ${service}: the registry's home is public`);
  }
  if ("links" in value) {
    problems.push(
      ...checkMap(
        value.links,
        "links",
        LINK_NAME,
        isRegistryLink,
        "an in-app path or an https: URL",
      ),
    );
    for (const [name, link] of isObject(value.links) ? Object.entries(value.links) : []) {
      const target = serviceAt(link, services);
      if (target)
        problems.push(`links.${name} must not lead to the service of ${target}: links are public`);
    }
  }
  return problems;
}

/** The entry whose service `value` leads to, when `value` is an absolute URL. */
function serviceAt(value: unknown, services: ReadonlyMap<string, string>): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  for (const host of serviceHosts(new URL(value))) {
    const service = services.get(host);
    if (service) return service;
  }
  return undefined;
}

const DEFAULT_PORTS: Readonly<Record<string, string>> = { "http:": "80", "https:": "443" };

/**
 * Where a URL leads, as keys to compare with a product service's: its host name without a
 * trailing dot, and its port. The scheme is left out, so `https://game.internal:3000` leads to
 * the service `http://game.internal:3000`. A URL without a port (its scheme's default) is also
 * keyed as `default`, so `https://motion.internal` leads to the service
 * `http://motion.internal`; and it is keyed by that default port, so it leads to the service
 * `http://motion.internal:443` too.
 */
function serviceHosts(url: URL): string[] {
  const name = url.hostname.replace(/\.+$/, "");
  if (url.port !== "") return [`${name}:${url.port}`];
  const port = DEFAULT_PORTS[url.protocol];
  return port ? [`${name}:default`, `${name}:${port}`] : [`${name}:default`];
}

/** Parses and validates a registry file; throws with every problem when it is invalid. */
export function parseRegistry(text: string): ProductRegistry {
  const value: unknown = JSON.parse(text);
  const problems = validateRegistry(value);
  if (problems.length > 0) {
    throw new Error(`invalid product registry:\n  ${problems.join("\n  ")}`);
  }
  return value as ProductRegistry;
}

function checkMap(
  value: unknown,
  at: string,
  key: RegExp,
  valid: (entry: unknown) => boolean,
  expected: string,
): string[] {
  if (!isObject(value)) return [`${at} must be an object`];
  return Object.entries(value).flatMap(([name, entry]) => [
    ...(key.test(name) ? [] : [`${at}: key ${JSON.stringify(name)} must match ${key.source}`]),
    ...(valid(entry) ? [] : [`${at}.${name} must be ${expected}`]),
  ]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoolean(value: unknown): boolean {
  return typeof value === "boolean";
}

function isServiceUrl(value: unknown): boolean {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}
