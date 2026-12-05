// @vitest-environment happy-dom
import { expect, it } from "vitest";
import type { RuntimeMode } from "@opendesignai/contracts";
import { bindTheme } from "./theme.ts";

function theme(mode: RuntimeMode, saved: string | null) {
  const doc = document.implementation.createHTMLDocument();
  const system = Object.assign(new EventTarget(), { matches: false });
  const stop = bindTheme(doc, { get: () => saved }, system as MediaQueryList, mode);
  return {
    value: () => doc.documentElement.dataset.theme,
    dark() {
      system.matches = true;
      system.dispatchEvent(new Event("change"));
    },
    stop,
  };
}

it("defaults embedded to system and releases its media listener", () => {
  const binding = theme("embedded", null);
  expect(binding.value()).toBe("light");
  binding.stop();
  binding.dark();
  expect(binding.value()).toBe("light");
});

it("tracks the system in embedded even when the web preference is fixed", () => {
  const binding = theme("embedded", '{"theme":"light"}');
  expect(binding.value()).toBe("light");
  binding.dark();
  expect(binding.value()).toBe("dark");
  binding.stop();
});

it("uses the saved embedded preference independently of web", () => {
  const binding = theme("embedded", '{"theme":"dark","embeddedTheme":"light"}');
  expect(binding.value()).toBe("light");
  binding.dark();
  expect(binding.value()).toBe("light");
  binding.stop();
});

it.each(["invalid json", "null", '{"theme":"paper"}', '{"theme":17}'])(
  "settles on dark for invalid web preferences (%j)",
  (saved) => {
    const binding = theme("web", saved);
    expect(binding.value()).toBe("dark");
    binding.stop();
  },
);
