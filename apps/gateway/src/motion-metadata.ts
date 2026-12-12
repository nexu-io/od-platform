import { createHash } from "node:crypto";
import {
  isInAppPath,
  negotiate,
  toCapabilityId,
  validateManifest,
  type HostOffer,
  type ProductManifest,
} from "@opendesignai/contracts";
import { satisfies, valid, validRange } from "semver";
import {
  MAX_MOTION_HOST_HINTS,
  MOTION_PRODUCT,
  isRecord,
  isReleaseFile,
  isReleaseVersion,
  sharedPackage,
  sharedSpecifiers,
  type SharedSpecifier,
} from "../../../registry/motion-delivery.ts";
import { serviceEndpoint } from "../../../registry/service-endpoint.ts";
import { HASHED_ASSET } from "../../../registry/shell-assets.ts";

interface RouteResources {
  modules: string[];
  styles: string[];
  preload: string[];
}

export interface MotionRelease {
  schema: 1;
  version: string;
  source: string;
  hostFingerprint?: string;
  manifest: ProductManifest;
  entry: string;
  entryStyles: string[];
  shared: Partial<Record<SharedSpecifier, string>>;
  routes: Record<"default" | "explore" | "editor", RouteResources>;
  files: Record<string, string>;
}

export interface MotionHostBuild {
  schema: 1;
  fingerprint: string;
  imports: Record<SharedSpecifier, { url: string; version: string }>;
  startup?: { names: SharedSpecifier[]; url: string }[];
  offers: Record<"connected" | "standalone", HostOffer>;
  files: Record<string, string>;
}

export function digest(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function readMotionHost(value: unknown): MotionHostBuild {
  if (
    !isRecord(value) ||
    !isRecord(value.imports) ||
    !isRecord(value.files) ||
    !isRecord(value.offers)
  ) {
    throw new Error("Invalid Motion host metadata");
  }
  const { fingerprint, ...body } = value;
  if (value.schema !== 1 || fingerprint !== digest(JSON.stringify(body))) {
    throw new Error("Invalid Motion host fingerprint");
  }
  if (
    !validOffer(value.offers.connected) ||
    !validOffer(value.offers.standalone) ||
    !Object.entries(value.files).every(
      ([path, hash]) => isSharedUrl(path) && isReleaseVersion(hash),
    )
  ) {
    throw new Error("Invalid Motion host capability offer or asset graph");
  }
  const files = value.files;
  const imports = value.imports;
  const startup = value.startup;
  if (
    startup !== undefined &&
    (!Array.isArray(startup) ||
      startup.length > MAX_MOTION_HOST_HINTS ||
      !startup.every(
        (hint: unknown) =>
          isRecord(hint) &&
          Array.isArray(hint.names) &&
          hint.names.length > 0 &&
          hint.names.length <= sharedSpecifiers.length &&
          hint.names.every((key: unknown) => sharedSpecifiers.some((name) => name === key)) &&
          isSharedUrl(hint.url) &&
          Object.hasOwn(files, hint.url),
      ))
  ) {
    throw new Error("Invalid Motion host startup hints");
  }
  if (
    Object.keys(imports).length !== sharedSpecifiers.length ||
    sharedSpecifiers.some((name) => {
      const entry = imports[name];
      return (
        !isRecord(entry) ||
        !isSharedUrl(entry.url) ||
        !Object.hasOwn(files, entry.url) ||
        typeof entry.version !== "string" ||
        !valid(entry.version)
      );
    })
  ) {
    throw new Error("Invalid Motion host import table");
  }
  return value as unknown as MotionHostBuild;
}

function isSharedUrl(path: unknown): path is string {
  return typeof path === "string" && HASHED_ASSET.test(path) && /^\/assets\/[\w-]+\.js$/.test(path);
}

function validOffer(value: unknown): value is HostOffer {
  return (
    isRecord(value) &&
    typeof value.specVersion === "string" &&
    /^\d+(?:\.\d+)*$/.test(value.specVersion) &&
    Array.isArray(value.capabilities) &&
    value.capabilities.every(
      (capability: unknown) =>
        isRecord(capability) &&
        typeof capability.name === "string" &&
        typeof capability.version === "string" &&
        Boolean(toCapabilityId(capability.name, capability.version)) &&
        (capability.status === "available" ||
          capability.status === "degraded" ||
          capability.status === "unavailable"),
    )
  );
}

export function readMotionRelease(value: unknown, app: string = MOTION_PRODUCT): MotionRelease {
  if (!isRecord(value)) throw new Error("Invalid Motion release");
  const { version, ...body } = value;
  const problems = validateManifest(body.manifest);
  if (problems.length) {
    throw new Error(
      `Invalid Motion manifest: ${problems.map(({ path, message }) => `${path} ${message}`).join(", ")}`,
    );
  }
  const product = body.manifest as ProductManifest;
  if (
    body.schema !== 1 ||
    !isReleaseVersion(version) ||
    digest(JSON.stringify(body)) !== version ||
    typeof body.source !== "string" ||
    !/^[a-f0-9]{40}$/.test(body.source) ||
    product.name !== app ||
    product.od.app?.mount.expose !== "./App" ||
    !isRecord(body.files) ||
    Object.keys(body.files).length > 5000 ||
    !Object.entries(body.files).every(
      ([file, hash]) => isReleaseFile(file) && isReleaseVersion(hash),
    ) ||
    !isRecord(body.shared) ||
    !Object.entries(body.shared).every(
      ([name, range]) =>
        sharedSpecifiers.some((specifier) => name === specifier) &&
        typeof range === "string" &&
        range.length > 0 &&
        range.length <= 160 &&
        Boolean(validRange(range)),
    )
  ) {
    throw new Error("Invalid Motion release metadata");
  }
  const files = body.files;
  const fileOf = (file: unknown, suffix: string): file is string =>
    typeof file === "string" && file.endsWith(suffix) && Object.hasOwn(files, file);
  const listOf = (items: unknown, suffix: string): items is string[] =>
    Array.isArray(items) &&
    items.every((file) => fileOf(file, suffix)) &&
    new Set(items).size === items.length;
  if (!fileOf(body.entry, ".js") || !listOf(body.entryStyles, ".css") || !isRecord(body.routes)) {
    throw new Error("Invalid Motion entry or styles");
  }
  const routes = body.routes;
  const entry = body.entry;
  const entryStyles = body.entryStyles;
  for (const key of ["default", "explore", "editor"]) {
    const route = routes[key];
    if (
      !isRecord(route) ||
      !listOf(route.modules, ".js") ||
      !route.modules.includes(entry) ||
      !listOf(route.styles, ".css") ||
      !entryStyles.every((style) => (route.styles as string[]).includes(style)) ||
      !listOf(route.preload, ".js") ||
      route.preload[0] !== entry ||
      route.preload.length > 3 ||
      !route.preload.every((file) => (route.modules as string[]).includes(file))
    ) {
      throw new Error(`Invalid Motion route graph: ${key}`);
    }
  }
  return value as unknown as MotionRelease;
}

export function checkMotionHost(
  release: MotionRelease,
  host: MotionHostBuild,
  service: string | undefined,
) {
  const offer =
    host.offers[
      serviceEndpoint(service, "account/summary", isInAppPath) ? "connected" : "standalone"
    ];
  const result = negotiate(release.manifest, offer);
  if (!result.load) {
    throw new Error(
      `Motion mount negotiation refused: ${result.outcome} ${result.missingRequired.join(", ")}`.trim(),
    );
  }
  if (
    !Object.hasOwn(release.shared, "react") ||
    !Object.hasOwn(release.shared, "react-dom/client")
  ) {
    throw new Error("Motion release must declare its React and renderer imports");
  }
  for (const name of sharedSpecifiers) {
    const range = release.shared[name];
    const { version } = host.imports[name];
    if (range && !satisfies(version, range)) {
      throw new Error(`Motion requires ${sharedPackage(name)} ${range}; host provides ${version}`);
    }
  }
}
