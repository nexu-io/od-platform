import { readFileSync } from "node:fs";
import { digest, identifier, record } from "./types.ts";
import type { Environment } from "./types.ts";

function text(value: unknown): string {
  if (typeof value !== "string" || !value.length) throw new Error("invalid catalog");
  return value;
}

function name(value: unknown): string {
  const parsed = identifier(value);
  if (!parsed) throw new Error("invalid catalog identifier");
  return parsed;
}

function optionalName(value: unknown) {
  return value === undefined ? {} : { argo: name(value) };
}

function httpsOrigin(value: unknown) {
  const url = new URL(text(value));
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("invalid catalog URL");
  return url.origin;
}

function environment(value: unknown): Environment {
  const data = record(value);
  const archive = record(data.archive);
  return {
    orbitApp: name(data.orbitApp),
    orbitEnvironment: name(data.orbitEnvironment),
    context: text(data.context),
    namespace: name(data.namespace),
    ...optionalName(data.argo),
    gateway: name(data.gateway),
    url: httpsOrigin(data.url),
    ...(data.orbitTargetUrl === undefined
      ? {}
      : { orbitTargetUrl: httpsOrigin(data.orbitTargetUrl) }),
    ...(data.archive === undefined
      ? {}
      : { archive: { bucket: name(archive.bucket), region: name(archive.region) } }),
    apps: Object.fromEntries(
      Object.entries(record(data.apps)).map(([key, raw]) => {
        const app = record(raw);
        return [
          name(key),
          {
            ...(app.orbitApp === undefined ? {} : { orbitApp: name(app.orbitApp) }),
            ...optionalName(app.argo),
            workload: name(app.workload),
            package: text(app.package),
            ...(digest(app.expectedDigest) ? { expectedDigest: digest(app.expectedDigest)! } : {}),
          },
        ];
      }),
    ),
  };
}

export function loadCatalog(path: string) {
  const input = record(JSON.parse(readFileSync(path, "utf8")));
  if (input.schema !== 1) throw new Error("unsupported catalog");
  return Object.fromEntries(
    Object.entries(record(input.environments)).map(([key, value]) => [
      name(key),
      value === null ? null : environment(value),
    ]),
  );
}
