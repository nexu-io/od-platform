import {
  hostErr,
  hostOk,
  isPlainObject,
  provideCapability,
  type ModelCatalog,
  type ModelInfo,
} from "@opendesignai/contracts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";

function empty(status: "unavailable" | "auth-required"): ModelCatalog {
  return { status, models: [], defaults: {} };
}

function parseModel(raw: unknown): ModelInfo | undefined {
  if (!isPlainObject(raw)) return;
  const { provider, modelId, label, modality, enabled } = raw;
  if (
    typeof provider !== "string" ||
    !provider ||
    typeof modelId !== "string" ||
    !modelId ||
    typeof label !== "string" ||
    !label ||
    typeof modality !== "string" ||
    !modality
  )
    return;
  return {
    id: `${provider}:${modelId}`,
    provider,
    modelId,
    label,
    kind: modality,
    enabled: enabled !== false,
  };
}

function parseCatalog(raw: unknown): ModelCatalog {
  if (!isPlainObject(raw) || !Array.isArray(raw.models)) return empty("unavailable");
  const models = raw.models.map(parseModel).filter((model) => model !== undefined);
  if (raw.models.length && !models.length) return empty("unavailable");
  return {
    status: models.length ? "ready" : "empty",
    ...(raw.mode === "opendesign" || raw.mode === "mock" ? { gateway: raw.mode } : {}),
    models,
    defaults: isPlainObject(raw.defaults)
      ? Object.fromEntries(
          Object.entries(raw.defaults).filter(
            (entry): entry is [string, string] =>
              entry[0] !== "__proto__" && typeof entry[1] === "string" && entry[1] !== "",
          ),
        )
      : {},
  };
}

export function createModels(service: string | undefined, changed: () => void) {
  const url = serviceEndpoint(service, "models/catalog");
  const legacy = serviceEndpoint(service, "models");
  const listeners = new Set<() => void>();
  let revision = 0;
  let cache: { catalog: ModelCatalog; expires: number } | undefined;
  let inFlight:
    | { controller: AbortController; refresh: boolean; promise: Promise<ModelCatalog> }
    | undefined;

  async function fetchCatalog(refresh: boolean, signal: AbortSignal) {
    const suffix = refresh ? "?refresh=true" : "";
    let response = await requestService(url && url + suffix, { signal });
    if (response?.status === 404)
      response = await requestService(legacy && legacy + suffix, { signal });
    if (response?.status === 401) return empty("auth-required");
    return response?.ok ? parseCatalog(await readResponse(response)) : empty("unavailable");
  }

  function load(refresh = false): Promise<ModelCatalog> {
    if (!url) return Promise.resolve(empty("unavailable"));
    if (inFlight) {
      if (!refresh || inFlight.refresh) return inFlight.promise;
      return inFlight.promise.then(() => load(true));
    }
    if (!refresh && cache && cache.expires > Date.now()) return Promise.resolve(cache.catalog);
    const controller = new AbortController();
    const { signal } = controller;
    const promise = fetchCatalog(refresh, signal)
      .then((catalog) => {
        if (signal.aborted) return empty("unavailable");
        cache =
          catalog.status === "ready" || catalog.status === "empty"
            ? { catalog, expires: Date.now() + 30_000 }
            : undefined;
        return catalog;
      })
      .finally(() => {
        if (inFlight?.controller === controller) inFlight = undefined;
      });
    inFlight = { controller, refresh, promise };
    return promise;
  }

  return {
    configured: url !== undefined,
    load,
    revision: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invalidate() {
      cache = undefined;
      inFlight?.controller.abort();
      inFlight = undefined;
      revision += 1;
      for (const listener of listeners) listener();
      changed();
    },
    provider: provideCapability("models@1", {
      async listModels({ kind, refresh }) {
        if (
          (kind !== undefined && (typeof kind !== "string" || !kind.trim())) ||
          (refresh !== undefined && typeof refresh !== "boolean")
        ) {
          return hostErr("INVALID_PARAMS", "Expected an optional model kind and refresh flag");
        }
        const catalog = await load(refresh);
        if (!kind || catalog.status !== "ready") return hostOk(catalog);
        const models = catalog.models.filter((model) => model.kind === kind);
        return hostOk({ ...catalog, models, status: models.length ? "ready" : "empty" });
      },
    }),
  };
}
