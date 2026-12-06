// @vitest-environment happy-dom
import { hostOk } from "@opendesignai/contracts";
import { createFakeHost, type FakeHost } from "@opendesignai/contracts/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createI18n, ShellProvider, type MessageValues } from "./index.ts";
import { render, settle } from "./render.fixture.ts";

// A product's own catalog: three locales, Japanese loaded on demand.
const languages = [
  { locale: "en", label: "English" },
  { locale: "zh-CN", label: "简体中文" },
  { locale: "ja", label: "日本語" },
] as const;
type Locale = (typeof languages)[number]["locale"];

const dictionaries: Record<Locale, Record<string, string>> = {
  en: {},
  "zh-CN": { "Hello, {name}": "你好，{name}", Skills: "技能", "Save (verb)": "保存" },
  ja: { "Hello, {name}": "こんにちは、{name}", Skills: "スキル" },
};
const loaded = new Set<Locale>(["en", "zh-CN"]);
const loads: { locale: Locale; finish(): void; fail(): void }[] = [];

const catalog = {
  languages,
  translate(locale: Locale, message: string, values: MessageValues = {}, context?: string) {
    const dictionary = loaded.has(locale) ? dictionaries[locale] : {};
    const text =
      (context ? dictionary[`${message} (${context})`] : undefined) ?? dictionary[message];
    return (text ?? message).replace(/\{(\w+)\}/g, (match, key: string) =>
      values[key] === undefined ? match : String(values[key]),
    );
  },
  sourceMessage(message: string, locale: Locale = "zh-CN") {
    const entry = Object.entries(dictionaries[locale]).find(([, text]) => text === message);
    return entry?.[0] ?? message;
  },
  isLocaleLoaded: (locale: Locale) => loaded.has(locale),
  ensureLocaleLoaded: (locale: Locale) =>
    new Promise<void>((resolve, reject) => {
      loads.push({
        locale,
        finish: () => {
          loaded.add(locale);
          resolve();
        },
        fail: () => reject(new Error("Catalog unavailable")),
      });
    }),
};

const { I18nProvider, useI18n, languages: menu, sourceMessage } = createI18n(catalog);

function Greeting() {
  const { t, locale, formatNumber } = useI18n();
  return (
    <p data-locale={locale}>
      {t("Hello, {name}", { name: "Ada" })} · {t("Save", {}, "verb")} · {formatNumber(1234.5)}
    </p>
  );
}

function LanguageMenu() {
  const { locale, setLocale } = useI18n();
  return (
    <select value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
      {menu.map((language) => (
        <option key={language.locale} value={language.locale}>
          {language.label}
        </option>
      ))}
    </select>
  );
}

/** One button per locale; clicking calls `setLocale`, unknown locales included. */
function LocaleButtons({ locales }: { locales: string[] }) {
  const { setLocale } = useI18n();
  return locales.map((locale) => (
    <button
      key={locale}
      type="button"
      data-set={locale}
      onClick={() => setLocale(locale as Locale)}
    >
      {locale}
    </button>
  ));
}

const click = (element: HTMLElement, locale: string) =>
  settle(() => element.querySelector<HTMLButtonElement>(`[data-set="${locale}"]`)?.click());

function mountInShell(host: FakeHost) {
  return render(
    <ShellProvider context={host.context()}>
      <I18nProvider>
        <Greeting />
        <LanguageMenu />
      </I18nProvider>
    </ShellProvider>,
  );
}

/** Mounts an `I18nProvider` with `initialLocale="zh-CN"` in a shell whose locale is `locale`. */
function mountWithInitialLocale(locale: string) {
  return render(
    <ShellProvider context={createFakeHost({ product: "acme", state: { locale } }).context()}>
      <I18nProvider initialLocale="zh-CN">
        <Greeting />
      </I18nProvider>
    </ShellProvider>,
  );
}

const text = (element: HTMLElement) => element.querySelector("p")?.textContent;
const shownLocale = (element: HTMLElement) => element.querySelector("p")?.dataset.locale;
const shellLocales = [
  { code: "en", label: "English" },
  { code: "zh-CN", label: "简体中文" },
  { code: "ja", label: "日本語" },
];

afterEach(() => {
  loaded.delete("ja");
  loads.length = 0;
  document.body.replaceChildren();
});

describe("useI18n and I18nProvider", () => {
  it("translate with the shell's locale from ctx.locale", async () => {
    const host = createFakeHost({ product: "acme", state: { locale: "zh-CN" } });
    const view = await mountInShell(host);
    expect(text(view.element)).toBe("你好，Ada · 保存 · 1,234.5");
    expect(shownLocale(view.element)).toBe("zh-CN");
    await view.unmount();
  });

  it("selects Traditional Chinese when the product offers it", async () => {
    const chinese = createI18n({
      languages: [
        { locale: "zh-CN", label: "Simplified Chinese" },
        { locale: "zh-TW", label: "Traditional Chinese" },
      ],
      translate: (locale) => locale,
    });
    function Locale() {
      return <p>{chinese.useI18n().locale}</p>;
    }
    const host = createFakeHost({ product: "acme", state: { locale: "zh-HK" } });
    const view = await render(
      <ShellProvider context={host.context()}>
        <chinese.I18nProvider>
          <Locale />
        </chinese.I18nProvider>
      </ShellProvider>,
    );
    expect(text(view.element)).toBe("zh-TW");
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh-CN" }));
    expect(text(view.element)).toBe("zh-CN");
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh-Hant" }));
    expect(text(view.element)).toBe("zh-TW");
    await view.unmount();
  });

  it("follow i18n@1 localeChanged and release the subscription on unmount", async () => {
    const host = createFakeHost({ product: "acme", state: { locale: "zh-CN" } });
    const view = await mountInShell(host);
    expect(host.activeSubscriptions()).toBe(1);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "en" }));
    expect(text(view.element)).toBe("Hello, Ada · Save · 1,234.5");
    // A locale the product lacks falls back to its language, then to the first locale.
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh" }));
    expect(shownLocale(view.element)).toBe("zh-CN");
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "fr" }));
    expect(shownLocale(view.element)).toBe("en");
    await view.unmount();
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("setLocale asks the shell through i18n@1 setLocale and switches when it agrees", async () => {
    const host = createFakeHost({ product: "acme" });
    const view = await mountInShell(host);
    const select = view.element.querySelector("select");
    expect(select?.value).toBe("en");
    await settle(() => {
      select!.value = "zh-CN";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(
      host.calls.filter((call) => call.kind === "invoke" && call.method === "setLocale"),
    ).toMatchObject([{ capability: "i18n@1", method: "setLocale", params: { locale: "zh-CN" } }]);
    expect(host.state.locale).toBe("zh-CN");
    expect(text(view.element)).toBe("你好，Ada · 保存 · 1,234.5");
    await view.unmount();
  });

  it("setLocale keeps the locale when the shell refuses it, and ignores unknown locales", async () => {
    const host = createFakeHost({ product: "acme" });
    const view = await render(
      <ShellProvider context={host.context()}>
        <I18nProvider>
          <Greeting />
          <LocaleButtons locales={["ja", "xx"]} />
        </I18nProvider>
      </ShellProvider>,
    );
    await click(view.element, "ja"); // the fake shell offers en and zh-CN only
    await click(view.element, "xx");
    expect(shownLocale(view.element)).toBe("en");
    expect(
      host.calls.flatMap((call) =>
        call.kind === "invoke" && call.method === "setLocale" ? [call.params] : [],
      ),
    ).toEqual([{ locale: "ja" }]);
    await view.unmount();
  });

  it("loads messages once when the locale event and the setLocale reply both select them", async () => {
    const host = createFakeHost({ product: "acme", state: { locales: shellLocales } });
    const view = await mountInShell(host);
    const select = view.element.querySelector("select");
    await settle(() => {
      select!.value = "ja";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loads.map((load) => load.locale)).toEqual(["ja"]);
    await settle(() => loads[0]?.finish());
    expect(shownLocale(view.element)).toBe("ja");
    await view.unmount();
  });

  it("reads the current shell locale when the mount snapshot missed a change", async () => {
    const host = createFakeHost({ product: "acme" });
    const context = host.context();
    host.state.locale = "zh-CN";
    const view = await render(
      <ShellProvider context={context}>
        <I18nProvider>
          <Greeting />
        </I18nProvider>
      </ShellProvider>,
    );
    expect(shownLocale(view.element)).toBe("zh-CN");
    await view.unmount();
  });

  it("keeps a locale event that arrives while the initial read is pending", async () => {
    const read = Promise.withResolvers<ReturnType<typeof hostOk<{ locale: string }>>>();
    const host = createFakeHost({
      product: "acme",
      handlers: { "i18n@1": { getLocale: () => read.promise } },
    });
    const view = await mountInShell(host);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh-CN" }));
    await settle(() => read.resolve(hostOk({ locale: "en" })));
    expect(shownLocale(view.element)).toBe("zh-CN");
    await view.unmount();
  });

  it("ignores a setLocale reply after the provider unmounts", async () => {
    const reply = Promise.withResolvers<ReturnType<typeof hostOk<{ locale: string }>>>();
    const host = createFakeHost({
      product: "acme",
      handlers: { "i18n@1": { setLocale: () => reply.promise } },
    });
    const view = await render(
      <ShellProvider context={host.context()}>
        <I18nProvider>
          <LocaleButtons locales={["ja"]} />
        </I18nProvider>
      </ShellProvider>,
    );
    await click(view.element, "ja");
    await view.unmount();
    await settle(() => reply.resolve(hostOk({ locale: "ja" })));
    expect(loads).toEqual([]);
  });

  it("keep the current locale on screen until the next one's messages load", async () => {
    const host = createFakeHost({ product: "acme", state: { locales: shellLocales } });
    const view = await mountInShell(host);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "ja" }));
    expect(shownLocale(view.element)).toBe("en");
    expect(loads.map((load) => load.locale)).toEqual(["ja"]);
    await settle(() => loads[0]?.finish());
    expect(text(view.element)).toBe("こんにちは、Ada · Save · 1,234.5");
    await view.unmount();
  });

  it("drop a load that a later switch overtook", async () => {
    const host = createFakeHost({ product: "acme", state: { locales: shellLocales } });
    const view = await mountInShell(host);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "ja" }));
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh-CN" }));
    await settle(() => loads[0]?.finish());
    expect(shownLocale(view.element)).toBe("zh-CN");
    await view.unmount();
  });

  it("keeps the current locale when replacement messages fail to load", async () => {
    const host = createFakeHost({ product: "acme", state: { locales: shellLocales } });
    const view = await mountInShell(host);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "ja" }));
    await settle(() => loads[0]?.fail());
    expect(shownLocale(view.element)).toBe("en");
    await view.unmount();
  });

  it("load the initial locale's messages when they are missing", async () => {
    const host = createFakeHost({
      product: "acme",
      state: { locale: "ja", locales: shellLocales },
    });
    const view = await mountInShell(host);
    expect(text(view.element)).toBe("Hello, Ada · Save · 1,234.5");
    await settle(() => loads[0]?.finish());
    expect(text(view.element)).toBe("こんにちは、Ada · Save · 1,234.5");
    await view.unmount();
  });

  it("never write <html lang>, the title, <meta> tags or storage", async () => {
    document.documentElement.lang = "de";
    document.title = "Shell";
    const host = createFakeHost({ product: "acme" });
    const view = await mountInShell(host);
    await settle(() => host.emit("i18n@1", "localeChanged", { locale: "zh-CN" }));
    await view.unmount();
    expect(document.documentElement.lang).toBe("de");
    expect(document.title).toBe("Shell");
    expect(document.head.querySelectorAll("meta")).toHaveLength(0);
    expect(localStorage.length).toBe(0);
    expect(host.state.storage.local.size).toBe(0);
  });

  it("ignore initialLocale inside a ShellProvider: the shell's locale resolves as for localeChanged", async () => {
    // A locale the product lacks falls back to the catalog's fallback, not to initialLocale.
    const french = await mountWithInitialLocale("fr");
    expect(shownLocale(french.element)).toBe("en");
    await french.unmount();
    const british = await mountWithInitialLocale("en-GB");
    expect(shownLocale(british.element)).toBe("en");
    await british.unmount();
  });

  it("work without a ShellProvider: initialLocale, and setLocale switches locally", async () => {
    const view = await render(
      <I18nProvider initialLocale="zh-CN">
        <Greeting />
        <LocaleButtons locales={["en"]} />
      </I18nProvider>,
    );
    expect(shownLocale(view.element)).toBe("zh-CN");
    await click(view.element, "en");
    expect(shownLocale(view.element)).toBe("en");
    await view.unmount();
  });

  it("give components outside any I18nProvider the fallback locale", async () => {
    const view = await render(<Greeting />);
    expect(text(view.element)).toBe("Hello, Ada · Save · 1,234.5");
    await view.unmount();
    const zh = createI18n({ ...catalog, fallbackLocale: "zh-CN" });
    function Plain() {
      const { t, formatDate } = zh.useI18n();
      return <p>{`${t("Skills")} ${formatDate(Date.UTC(2026, 11, 3), { timeZone: "UTC" })}`}</p>;
    }
    const other = await render(<Plain />);
    expect(text(other.element)).toBe("技能 2026/12/3");
    await other.unmount();
  });

  it("refuse a catalog without languages", () => {
    expect(() => createI18n({ languages: [], translate: () => "" })).toThrow(/no languages/);
  });
});

describe("languages", () => {
  it("is the product's own list, unchanged", () => {
    expect(menu).toBe(languages);
  });
});

describe("sourceMessage", () => {
  it("uses the catalog's reverse lookup, with its default locale", () => {
    expect(sourceMessage("技能")).toBe("Skills");
    expect(sourceMessage("スキル", "ja")).toBe("Skills");
    expect(sourceMessage("Skills")).toBe("Skills");
  });

  it("returns the message unchanged when the catalog has none", () => {
    const plain = createI18n({ languages, translate: catalog.translate });
    expect(plain.sourceMessage("技能")).toBe("技能");
  });
});
