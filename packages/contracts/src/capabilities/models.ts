/**
 * `models@1` (optional): the model catalog the shell manages, so products share one list
 * of models, providers and defaults instead of each fetching their own.
 */
import type { CapabilityDefinition } from "./types.ts";

/** Known kinds: text, image, video, audio, transcription, embedding, reranker. */
export type ModelKind = string;

export type ModelInfo = {
  /** Catalog key, `provider:modelId`. */
  id: string;
  provider: string;
  modelId: string;
  label: string;
  kind: ModelKind;
  enabled: boolean;
};

export type ModelCatalog = {
  /** `empty`: the catalog loaded but has no models; `auth-required`: sign-in needed first. */
  status: "ready" | "empty" | "auth-required" | "unavailable";
  /** Which gateway serves the models; `opendesign` is the unified cloud gateway. */
  gateway?: "opendesign" | "mock" | "custom";
  models: ModelInfo[];
  /** Default model id per kind. */
  defaults: Record<string, string>;
};

export type ModelsV1 = {
  methods: {
    listModels: { params: { kind?: ModelKind; refresh?: boolean }; result: ModelCatalog };
  };
  events: {
    /** The catalog changed (providers edited in settings, account switched). */
    catalogChanged: null;
  };
};

export const MODELS_V1: CapabilityDefinition = {
  id: "models@1",
  methods: ["listModels"],
  events: ["catalogChanged"],
};
