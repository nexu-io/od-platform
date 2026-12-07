import type { JsonValue } from "./json.ts";

export interface ProductServerContext {
  path: string;
  locale: string;
  signal: AbortSignal;
  /** Reads a declared public dependency without forwarding request credentials. */
  fetchData(name: string, query?: URLSearchParams): Promise<unknown>;
}

export interface ProductViewProps {
  data: JsonValue;
  path: string;
  locale: string;
}

export interface ProductServerModule<View> {
  load(context: ProductServerContext): Promise<JsonValue>;
  View: View;
}

export interface ProductHydrateModule<View> {
  View: View;
  /** Mount the existing product after hydration and retire the first view once it is ready. */
  handoff?: boolean;
}
