/**
 * React i18n adapters with the signatures products used with the shell's i18n module:
 * `I18nProvider`, `useI18n`, `languages` and `sourceMessage`.
 *
 * The shell owns the language: the locale comes from `ctx.locale` and `i18n@1`
 * `localeChanged`, and `setLocale` asks the shell through `i18n@1` `setLocale`. The product
 * owns its messages: it passes its catalog (its locales and its `translate`) to `createI18n`
 * once, and the adapters translate with it. Nothing here writes `<html lang>`, the title,
 * `<meta>` tags or storage (docs/contract.md §4).
 */
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { useShellBinding } from "./binding.ts";

/** One locale a product has messages for: `{ locale: "zh-CN", label: "简体中文" }`. */
export type LanguageOption = { readonly locale: string; readonly label: string };

/** The locales of a `languages` list, as a union: `"en" | "zh-CN" | …`. */
export type LocaleOf<Languages extends readonly LanguageOption[]> = Languages[number]["locale"];

/** Interpolation values for `t()`, as the product's `translate` takes them. */
export type MessageValues = Record<string, string | number>;

/** The product's own messages, passed to `createI18n` once. */
export interface MessageCatalog<Languages extends readonly LanguageOption[], Values> {
  /** Locales the product has messages for, in menu order. `languages` returns it as is. */
  languages: Languages;
  /** Translates `message` (the source text or key) into `locale`. */
  translate: (
    locale: LocaleOf<Languages>,
    message: string,
    values?: Values,
    context?: string,
  ) => string;
  /** Maps translated text back to its source message; `sourceMessage` uses it when present. */
  sourceMessage?: (message: string, locale?: LocaleOf<Languages>) => string;
  /** Whether `locale`'s messages are loaded; without it every locale counts as loaded. */
  isLocaleLoaded?: (locale: LocaleOf<Languages>) => boolean;
  /** Loads `locale`'s messages; the current locale stays on screen until they arrive. */
  ensureLocaleLoaded?: (locale: LocaleOf<Languages>) => Promise<void>;
  /** Locale for when the shell's is not in `languages`; defaults to the first entry. */
  fallbackLocale?: LocaleOf<Languages>;
}

/** What `useI18n()` returns. */
export interface I18nTools<Locale extends string, Values> {
  locale: Locale;
  t: (message: string, values?: Values, context?: string) => string;
  formatDate: (date: number | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatNumber: (number: number, options?: Intl.NumberFormatOptions) => string;
  /** Asks the shell to switch the whole app's language; ignores locales not in `languages`. */
  setLocale: (locale: Locale) => void;
}

export interface I18nProviderProps<Locale extends string> {
  children: ReactNode;
  /**
   * The locale without a `ShellProvider` (tests, standalone use). Ignored inside one: the
   * shell's locale applies, resolved as for `localeChanged`.
   */
  initialLocale?: Locale;
}

/** The adapters `createI18n` returns, bound to one product's catalog. */
export interface I18nAdapters<Languages extends readonly LanguageOption[], Values> {
  I18nProvider: (props: I18nProviderProps<LocaleOf<Languages>>) => JSX.Element;
  useI18n: () => I18nTools<LocaleOf<Languages>, Values>;
  languages: Languages;
  /** The catalog's `sourceMessage`; returns `message` unchanged when the catalog has none. */
  sourceMessage: (message: string, locale?: LocaleOf<Languages>) => string;
}

/**
 * Binds the i18n adapters to the product's message catalog. Call it once per product and export
 * the results under the names the product's code imports:
 *
 * ```ts
 * export const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);
 * ```
 *
 * `I18nProvider` follows the shell's locale when it is inside a `ShellProvider`. A component
 * outside any `I18nProvider` gets the fallback locale and a `setLocale` that does nothing.
 */
export function createI18n<
  const Languages extends readonly LanguageOption[],
  Values = MessageValues,
>(catalog: MessageCatalog<Languages, Values>): I18nAdapters<Languages, Values> {
  type Locale = LocaleOf<Languages>;
  const locales: Locale[] = catalog.languages.map((language) => language.locale);
  const first = catalog.fallbackLocale ?? locales[0];
  if (first === undefined) throw new Error("createI18n: the catalog lists no languages");
  const fallback: Locale = first;

  /** The product locale for a BCP 47 tag: the same tag, else the first with its language. */
  const resolve = (tag: unknown): Locale | undefined => {
    if (typeof tag !== "string") return undefined;
    const lower = tag.toLowerCase();
    const language = lower.split("-")[0];
    return (
      locales.find((locale) => locale.toLowerCase() === lower) ??
      locales.find((locale) => locale.toLowerCase().split("-")[0] === language)
    );
  };
  const loads = new Map<Locale, Promise<void>>();
  const load = (locale: Locale): Promise<void> | undefined => {
    const ensure = catalog.ensureLocaleLoaded;
    if (!ensure || catalog.isLocaleLoaded?.(locale)) return undefined;
    const pending = loads.get(locale);
    if (pending) return pending;
    const next = Promise.resolve().then(() => catalog.ensureLocaleLoaded?.(locale));
    loads.set(locale, next);
    void next.then(
      () => {
        if (catalog.isLocaleLoaded) loads.delete(locale);
      },
      () => loads.delete(locale),
    );
    return next;
  };

  const tools = (
    locale: Locale,
    setLocale: (locale: Locale) => void,
  ): I18nTools<Locale, Values> => ({
    locale,
    t: (message, values, context) => catalog.translate(locale, message, values, context),
    formatDate: (date, options) => new Intl.DateTimeFormat(locale, options).format(date),
    formatNumber: (number, options) => new Intl.NumberFormat(locale, options).format(number),
    setLocale,
  });

  const I18nContext = createContext<I18nTools<Locale, Values>>(tools(fallback, () => {}));

  function I18nProvider({ children, initialLocale }: I18nProviderProps<Locale>): JSX.Element {
    const shell = useShellBinding();
    const i18n = shell?.core.i18n;
    const initial = shell
      ? (resolve(shell.context.locale) ?? fallback)
      : (initialLocale ?? fallback);
    const [shown, setShown] = useState(() => ({ locale: initial, loaded: 0 }));
    const revision = useRef({ locale: 0, event: 0, command: 0 });

    const apply = useCallback((next: Locale) => {
      const sequence = ++revision.current.locale;
      const pending = load(next);
      if (!pending) {
        setShown((current) => (current.locale === next ? current : { ...current, locale: next }));
        return;
      }
      void pending.then(
        () => {
          if (revision.current.locale === sequence) {
            setShown((current) => ({ locale: next, loaded: current.loaded + 1 }));
          }
        },
        () => {},
      );
    }, []);

    const applyInitial = useEffectEvent(() => apply(initial));
    const onLocaleChanged = useEffectEvent(({ locale }: { locale: string }) => {
      revision.current.event += 1;
      apply(resolve(locale) ?? fallback);
    });

    useEffect(() => {
      applyInitial();
      const current = revision.current;
      const sequence = current.locale;
      // Subscribe before reading so a change during the initial read wins over its snapshot.
      const unsubscribe = i18n?.on("localeChanged", (payload) => onLocaleChanged(payload));
      void i18n?.getLocale().then((result) => {
        if (current.locale === sequence && result.ok) {
          apply(resolve(result.data.locale) ?? fallback);
        }
      });
      return () => {
        current.locale += 1;
        current.command += 1;
        unsubscribe?.();
      };
    }, [i18n, apply]);

    const setLocale = useCallback(
      (next: Locale) => {
        if (!locales.includes(next)) return;
        if (!i18n) {
          apply(next);
          return;
        }
        const command = ++revision.current.command;
        const event = revision.current.event;
        void i18n.setLocale({ locale: next }).then((result) => {
          if (
            revision.current.command === command &&
            revision.current.event === event &&
            result.ok
          ) {
            apply(resolve(result.data.locale) ?? next);
          }
        });
      },
      [i18n, apply],
    );

    const value = useMemo(() => tools(shown.locale, setLocale), [shown, setLocale]);
    return createElement(I18nContext, { value }, children);
  }

  function useI18n(): I18nTools<Locale, Values> {
    return useContext(I18nContext);
  }

  return {
    I18nProvider,
    useI18n,
    languages: catalog.languages,
    sourceMessage: (message, locale) =>
      catalog.sourceMessage === undefined ? message : catalog.sourceMessage(message, locale),
  };
}
