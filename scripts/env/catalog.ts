import { readFileSync } from "node:fs";
import { digest, httpsOrigin, identifier, record } from "./types.ts";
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

function origin(value: unknown) {
  const url = httpsOrigin(value);
  if (!url) throw new Error("invalid catalog URL");
  return url;
}

function pin(value: unknown) {
  if (value === undefined) return {};
  const expectedDigest = digest(value);
  if (!expectedDigest) throw new Error("invalid catalog digest");
  return { expectedDigest };
}

function registryScopes(value: unknown, apps: string[]) {
  if (value === undefined) return {};
  if (!Array.isArray(value) || !value.length) throw new Error("invalid registry scopes");
  return {
    registryScopes: value.map((scope: unknown) => {
      if (
        !Array.isArray(scope) ||
        !scope.length ||
        new Set(scope).size !== scope.length ||
        !apps.every((app) => scope.includes(app))
      )
        throw new Error("invalid registry scope");
      return scope.map(name).toSorted();
    }),
  };
}

function environment(value: unknown): Environment {
  const data = record(value);
  const archive = record(data.archive);
  return {
    orbitApp: name(data.orbitApp),
    orbitEnvironment: name(data.orbitEnvironment),
    context: text(data.context),
    cluster: name(data.cluster),
    namespace: name(data.namespace),
    ...optionalName(data.argo),
    gateway: name(data.gateway),
    url: origin(data.url),
    ...(data.orbitTargetUrl === undefined ? {} : { orbitTargetUrl: origin(data.orbitTargetUrl) }),
    ...(data.archive === undefined
      ? {}
      : { archive: { bucket: name(archive.bucket), region: name(archive.region) } }),
    ...registryScopes(data.registryScopes, Object.keys(record(data.apps))),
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
            ...pin(app.expectedDigest),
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
