import { describe, expect, it } from "vitest";
import { negotiateLocale } from "./index.ts";

describe("negotiateLocale", () => {
  it.each([
    ["zh-HK", ["en", "zh-CN", "zh-TW"], "zh-TW"],
    ["zh-Hant", ["zh-CN", "zh-TW"], "zh-TW"],
    ["zh-HK", ["en", "zh-CN"], "zh-CN"],
    ["ZH-hk", ["zh-TW", "zh-HK"], "zh-HK"],
    ["en-GB", ["en-AU", "en-US"], "en-AU"],
    ["fr", ["en", "zh-CN"], undefined],
    ["invalid_tag", ["en"], undefined],
    [null, ["en"], undefined],
  ] as const)("selects the locale for %s from %j", (requested, supported, expected) => {
    expect(negotiateLocale(requested, supported)).toBe(expected);
  });
});
