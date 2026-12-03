/**
 * The eight shell-module symbols the S2 survey classed as mechanical replacements, with the
 * signatures they have in the Motion snapshot it surveyed. Transcribed by hand from openmotion
 * (Apache-2.0) `studio/src/i18n/I18n.tsx`, `studio/src/i18n/messages.ts`,
 * `studio/src/i18n/manifest.ts`, `studio/src/motion/tracking.ts`, `studio/src/motion/reporting.ts`
 * and `tracking/core.ts`; inferred return types are written out. Types only, for
 * `signatures.test.ts`, which covers both ways product code uses them: called directly, and
 * passed as a value (`trackMotion` handed to a parameter typed the old generic way). The event
 * registry is cut down to two events; the generic signatures do not depend on it.
 */
import type { JSX, ReactNode } from "react";

// studio/src/i18n/manifest.ts (re-exported by messages.ts and I18n.tsx)
type Languages = readonly [
  { readonly locale: "en"; readonly label: "English" },
  { readonly locale: "zh-CN"; readonly label: "简体中文" },
  { readonly locale: "ja"; readonly label: "日本語" },
  { readonly locale: "ko"; readonly label: "한국어" },
  { readonly locale: "de"; readonly label: "Deutsch" },
  { readonly locale: "fr"; readonly label: "Français" },
  { readonly locale: "ru"; readonly label: "Русский" },
  { readonly locale: "es"; readonly label: "Español" },
  { readonly locale: "pt-BR"; readonly label: "Português (BR)" },
  { readonly locale: "it"; readonly label: "Italiano" },
  { readonly locale: "tr"; readonly label: "Türkçe" },
];
type Locale = Languages[number]["locale"];
type MessageValues = Record<string, string | number>;

// tracking/core.ts
type Rule =
  | "project_id"
  | "uuid"
  | "code"
  | "slug"
  | "text"
  | "timestamp"
  | "boolean"
  | "integer"
  | readonly string[]
  | { readonly min: number; readonly max: number };
type Registry = Record<string, { fields: Record<string, Rule>; required: readonly string[] }>;
type RuleValue<R> = R extends readonly string[]
  ? R[number]
  : R extends "boolean"
    ? boolean
    : R extends "integer" | { readonly min: number; readonly max: number }
      ? number
      : string;
export type EventFields<S extends Registry[string]> = {
  [K in S["required"][number]]: K extends keyof S["fields"] ? RuleValue<S["fields"][K]> : never;
} & {
  [K in Exclude<keyof S["fields"], S["required"][number]>]?: RuleValue<S["fields"][K]>;
};

// tracking/events.ts, cut down to two studio events
export type StudioEvents = {
  readonly page_view: {
    readonly fields: {
      readonly page_name: readonly ["home", "explore", "studio"];
      readonly view_id: "uuid";
      readonly embedded: "boolean";
    };
    readonly required: readonly ["page_name"];
  };
  readonly ui_click: {
    readonly fields: {
      readonly page_name: readonly ["home", "explore", "studio"];
      readonly element: "code";
      readonly position: "integer";
    };
    readonly required: readonly ["page_name", "element"];
  };
};
export type StudioEvent = keyof StudioEvents;
// studio/src/motion/reporting.ts
type Fields<E extends StudioEvent> = EventFields<StudioEvents[E]>;

/** The modules' exports, as one object type: what `import * as` would give. */
export interface LegacyShellModules {
  // studio/src/i18n/manifest.ts, re-exported by messages.ts and I18n.tsx
  languages: Languages;
  // studio/src/i18n/messages.ts
  isLocaleLoaded: (locale: Locale) => boolean;
  ensureLocaleLoaded: (locale: Locale) => Promise<void>;
  sourceMessage: (message: string, locale?: Locale) => string;
  translate: (locale: Locale, message: string, values?: MessageValues, context?: string) => string;
  // studio/src/i18n/I18n.tsx: `useI18n = () => useContext(I18nContext)`, the context created
  // from `{ ...languageTools("en"), setLocale: (_locale: Locale) => {} }`.
  useI18n: () => {
    setLocale: (_locale: Locale) => void;
    locale: Locale;
    t: (message: string, values?: MessageValues, context?: string) => string;
    formatDate: (date: number | Date, options?: Intl.DateTimeFormatOptions) => string;
    formatNumber: (number: number, options?: Intl.NumberFormatOptions) => string;
  };
  useRouteDocumentTitle: (title: string | null | undefined) => void;
  I18nProvider: ({
    children,
    initialLocale,
  }: {
    children: ReactNode;
    initialLocale?: Locale;
  }) => JSX.Element;
  // studio/src/motion/tracking.ts
  trackMotion: <E extends StudioEvent>(
    event: E,
    properties: EventFields<StudioEvents[E]>,
  ) => Promise<"config_unavailable" | "disabled" | "invalid" | "duplicate" | "full" | "queued">;
  flushMotionTracking: () => Promise<"accepted" | "retry" | "drop" | "disabled" | "empty">;
  // studio/src/motion/reporting.ts
  send: <E extends StudioEvent>(event: E, properties: Fields<E>) => void;
}
