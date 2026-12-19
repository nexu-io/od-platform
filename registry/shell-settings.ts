import { readSidebar, type SidebarSettings } from "./sidebar.ts";
import { isShellLocale, type ShellLocale } from "./shell-locales.ts";

export interface ShellRuntimeSettings {
  sidebar?: SidebarSettings;
  defaultLocale?: ShellLocale;
  services?: Record<string, string>;
  telemetry?: { sentry?: SentrySettings; navigationSampleRate?: number };
}

interface SentrySettings {
  dsn?: string;
  environment?: string;
  release?: string;
  tracesSampleRate?: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const serviceName = /^[a-z][A-Za-z0-9-]{0,63}$/;

export function readShellRuntimeSettings(
  value: Record<string, unknown>,
  isInAppPath: (value: unknown) => value is string,
) {
  const settings: ShellRuntimeSettings = {};
  const problems: string[] = [];
  if ("sidebar" in value) {
    const sidebar = readSidebar(value.sidebar, isInAppPath);
    if (sidebar) settings.sidebar = sidebar;
    else problems.push("sidebar requires product frames and named in-app item paths");
  }
  if ("defaultLocale" in value) {
    if (isShellLocale(value.defaultLocale)) settings.defaultLocale = value.defaultLocale;
    else problems.push("defaultLocale must be a supported shell locale");
  }
  if ("services" in value) {
    if (!isObject(value.services)) {
      problems.push("services must be an object");
    } else {
      const entries: [string, string][] = [];
      for (const [name, prefix] of Object.entries(value.services)) {
        if (!serviceName.test(name) || !isInAppPath(prefix) || /[?#]/.test(prefix)) {
          problems.push(
            `services.${name} must name a same-origin path prefix without a query or fragment`,
          );
        } else {
          entries.push([name, prefix]);
        }
      }
      if (entries.length > 0) settings.services = Object.fromEntries(entries);
    }
  }
  if ("telemetry" in value) {
    if (!isObject(value.telemetry)) {
      problems.push("telemetry must be an object");
    } else {
      const telemetry: NonNullable<ShellRuntimeSettings["telemetry"]> = {};
      for (const [name, entry] of Object.entries(value.telemetry)) {
        if (name === "sentry") {
          const sentry = readSentry(entry, problems);
          if (sentry) telemetry.sentry = sentry;
        } else if (name === "navigationSampleRate") {
          if (typeof entry === "number" && entry >= 0 && entry <= 1) {
            telemetry.navigationSampleRate = entry;
          } else problems.push("telemetry.navigationSampleRate must be a number from 0 to 1");
        } else problems.push(`unsupported telemetry setting: ${name}`);
      }
      if (Object.keys(telemetry).length > 0) settings.telemetry = telemetry;
    }
  }
  return { settings, problems };
}

function readSentry(value: unknown, problems: string[]): SentrySettings | undefined {
  if (!isObject(value)) {
    problems.push("telemetry.sentry must be an object");
    return undefined;
  }
  const sentry: SentrySettings = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "dsn" && isSentryDsn(entry)) {
      sentry.dsn = entry;
    } else if (
      (key === "environment" || key === "release") &&
      typeof entry === "string" &&
      entry.trim() !== ""
    ) {
      sentry[key] = entry;
    } else if (
      key === "tracesSampleRate" &&
      typeof entry === "number" &&
      entry >= 0 &&
      entry <= 1
    ) {
      sentry.tracesSampleRate = entry;
    } else {
      problems.push(`invalid telemetry.sentry.${key}`);
    }
  }
  return Object.keys(sentry).length > 0 ? sentry : undefined;
}

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isSentryDsn(value: unknown): value is string {
  if (typeof value !== "string" || /[\s?#]/u.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  const supported =
    url.protocol === "https:" || (url.protocol === "http:" && loopback.has(url.hostname));
  return supported && url.username !== "" && url.password === "" && /\/\d+\/?$/.test(url.pathname);
}
