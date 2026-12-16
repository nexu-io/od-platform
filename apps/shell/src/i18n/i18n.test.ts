import { describe, expect, it, vi } from "vitest";
import { shellLocales, type ShellLocale } from "../../../../registry/shell-locales.ts";
import { createI18n } from "./i18n.ts";
import { formatShellMessage, loadShellMessages } from "./messages.ts";

describe("shell locale negotiation", () => {
  it.each([
    [["zh-HK", "fr"], "zh-CN"],
    [["pl-PL", "pt-PT", "en"], "pt-BR"],
    [["en_US", "ja"], "en"],
    [["fr-CA", "ja"], "fr"],
    [["", "bad_tag", "pl-PL"], "it"],
    [[], "it"],
  ] as const)(
    "uses the first supported browser language or the registry default (%j)",
    (languages, locale) => {
      expect(createI18n({ languages, defaultLocale: "it" }).getSnapshot().locale).toBe(locale);
    },
  );

  it.each([null, "pl", "zh-HK", ""])("ignores an unavailable saved choice (%j)", (saved) => {
    const storage = { get: () => saved, set() {}, remove() {} };
    expect(createI18n({ languages: ["ko-KR"], storage }).getSnapshot().locale).toBe("ko");
  });

  it("falls back to English if the registry has no default and storage is inaccessible", () => {
    const storage = {
      get() {
        throw new Error("storage blocked");
      },
      set() {},
      remove() {},
    };
    expect(createI18n({ languages: ["pl"], storage }).getSnapshot().locale).toBe("en");
  });
});

const placeholders = (text: string) =>
  [...text.matchAll(/\{\w+\}/g)].map(([token]) => token).toSorted();

describe("shell catalogs", () => {
  it("falls back to source copy when a catalog import fails", async () => {
    vi.doMock("./locales/de.json", () => {
      throw new Error("Catalog unavailable");
    });
    try {
      const messages = await loadShellMessages("de");
      expect(messages).toBeUndefined();
      expect(formatShellMessage(messages, "Settings")).toBe("Settings");
    } finally {
      vi.doUnmock("./locales/de.json");
    }
  });

  it("interpolates catalog values and preserves missing arguments in source copy", async () => {
    const messages = await loadShellMessages("de");
    expect(formatShellMessage(messages, "Use {model} as default", { model: "V3" })).toBe(
      "V3 als Standard verwenden",
    );
    expect(formatShellMessage(undefined, "{count} items in {name}", { count: 0 })).toBe(
      "0 items in {name}",
    );
  });

  it.each(shellLocales.map(({ code }) => code))(
    "has the complete shell namespace in %s",
    async (code: ShellLocale) => {
      const english = Object.keys((await loadShellMessages("en")) ?? {}).toSorted();
      const messages = (await loadShellMessages(code)) ?? {};
      expect(english).toHaveLength(389);
      expect(messages["Reload this page"]).toBeTruthy();
      expect(Object.keys(messages).toSorted()).toEqual(english);
      expect(Object.values(messages).map(placeholders)).toEqual(
        Object.keys(messages).map(placeholders),
      );
      expect(Object.values(messages).every((text) => text.length > 0)).toBe(true);
    },
  );
});
