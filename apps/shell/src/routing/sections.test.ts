import { expect, it } from "vitest";
import {
  legacySettingsLocation,
  resolveSettingsSection,
  settingsSections,
} from "../../../../registry/sections.ts";

it.each([
  ...Object.keys(settingsSections).map((section) => [section, section]),
  ["providers", "models"],
  ["local", "models"],
  ["general", "appearance"],
])("resolves settings bookmark %s to %s", (from, to) => {
  expect(resolveSettingsSection(from)).toBe(to);
  expect(
    legacySettingsLocation({ search: `?page=settings&section=${from}&embed=1`, hash: "#settings" }),
  ).toEqual({ pathname: `/settings/${to}`, search: "embed=1", hash: "#settings" });
});

it.each(["?page=settings", "?page=settings&section="])(
  "keeps the settings index for %s",
  (search) => {
    expect(legacySettingsLocation({ search, hash: "#settings" })).toEqual({
      pathname: "/settings",
      search: "",
      hash: "#settings",
    });
  },
);

it.each([
  "?page=settings&section=brand-kit",
  "?page=settings&section=unknown",
  "?page=settings&section=toString",
  "?page=other&section=models",
  "?section=account",
])("leaves %s for the remaining routing rules", (search) => {
  expect(legacySettingsLocation({ search, hash: "#settings" })).toBeUndefined();
});
