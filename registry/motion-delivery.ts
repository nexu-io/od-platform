import { SOURCE_MAP_PATH } from "./source-maps.ts";

export const MOTION_PACKAGE = "@opendesignai/motion";
export const MOTION_PRODUCT = "motion";
export const MOTION_ENTRY = "@od/motion";
export const MOTION_RELEASES_PATH = "/__od/motion/";
export const MOTION_RELEASE_SCRIPT = "od-motion-release";
export const SHARED_BUILD_FILE = ".od-motion-host.json";
export const APP_RELEASE_METADATA_LIMIT = 8 * 1024 * 1024;
export const TEST_MOTION_PARTITION = "motion-mount-shared-test";
export const TEST_APP_ARCHIVE_PREFIX = "app-releases/test/";

export const sharedSpecifiers = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react/compiler-runtime",
  "react-dom",
  "react-dom/client",
  "react-router",
  "react-router/dom",
  "@opendesignai/contracts",
  "@opendesignai/shell-sdk",
  "@opendesignai/shell-sdk/react",
] as const;

export type SharedSpecifier = (typeof sharedSpecifiers)[number];

export const MAX_MOTION_HOST_HINTS = 10;

export function sharedPackage(specifier: SharedSpecifier): string {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

export function isReleaseVersion(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function isReleaseFile(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 512 &&
    !SOURCE_MAP_PATH.test(value) &&
    /^(?:[A-Za-z0-9_-][\w.-]*\/)*[A-Za-z0-9_-][\w.-]*\.[A-Za-z0-9]+$/.test(value)
  );
}

export function appReleasePath(app: string): string {
  return app === MOTION_PRODUCT ? MOTION_RELEASES_PATH : `/__od/releases/${app}/`;
}

export function motionReleaseBase(version: string, app: string = MOTION_PRODUCT): string {
  return `${appReleasePath(app)}${version}/`;
}

export function releaseScriptId(app: string): string {
  return app === MOTION_PRODUCT ? MOTION_RELEASE_SCRIPT : `od-${app}-release`;
}

export function releaseEntry(app: string): string {
  return app === MOTION_PRODUCT ? MOTION_ENTRY : `@od/${app}`;
}

export interface MotionDocumentRelease {
  version: string;
  manifest: unknown;
  styles: string[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
