/**
 * The adapters keep the signatures of the shell-module symbols they replace, so product code
 * changes its import path and nothing else, except where it passes `trackMotion` or `send` as a
 * value to a parameter typed the old generic way (docs/motion-migration.md, "Passing `trackMotion`
 * and `send` as values"). `pnpm typecheck` checks the assertions below against the original
 * declarations in `legacy-shell-modules.fixture.ts`.
 */
import { describe, expectTypeOf, it } from "vitest";
import { createI18n, createTracker, useRouteDocumentTitle } from "./index.ts";
import type {
  EventFields,
  LegacyShellModules as Legacy,
  StudioEvent,
  StudioEvents,
} from "./legacy-shell-modules.fixture.ts";

/** The product's events, written once from the registry it already has. */
type ProductEvents = { [E in StudioEvent]: EventFields<StudioEvents[E]> };

/**
 * What a product writes once, on its side: its own catalog, and one alias per symbol. Never
 * called; only its type matters.
 */
function productShellModule(messages: Legacy) {
  const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);
  const tracker = createTracker<ProductEvents>();
  return {
    useI18n,
    I18nProvider,
    languages,
    sourceMessage,
    useRouteDocumentTitle,
    trackMotion: tracker.track,
    send: tracker.send,
    flushMotionTracking: tracker.flush,
  };
}
type Adapters = ReturnType<typeof productShellModule>;
declare const adapters: Adapters;
declare const legacy: Legacy;

describe("adapter signatures match the shell modules they replace", () => {
  it("useI18n: identical, down to what it returns", () => {
    expectTypeOf<Adapters["useI18n"]>().toEqualTypeOf<Legacy["useI18n"]>();
  });

  it("I18nProvider: identical props and return type", () => {
    expectTypeOf<Adapters["I18nProvider"]>().toEqualTypeOf<Legacy["I18nProvider"]>();
  });

  it("languages: the product's own list, with its literal type", () => {
    expectTypeOf<Adapters["languages"]>().toEqualTypeOf<Legacy["languages"]>();
  });

  it("sourceMessage: identical", () => {
    expectTypeOf<Adapters["sourceMessage"]>().toEqualTypeOf<Legacy["sourceMessage"]>();
  });

  it("useRouteDocumentTitle: identical", () => {
    expectTypeOf<Adapters["useRouteDocumentTitle"]>().toEqualTypeOf<
      Legacy["useRouteDocumentTitle"]
    >();
  });

  it("flushMotionTracking: identical, receipts included", () => {
    expectTypeOf<Adapters["flushMotionTracking"]>().toEqualTypeOf<Legacy["flushMotionTracking"]>();
  });

  it("trackMotion: the same parameters for every event, the same receipts", () => {
    expectTypeOf<typeof adapters.trackMotion<"page_view">>().toEqualTypeOf<
      typeof legacy.trackMotion<"page_view">
    >();
    expectTypeOf<typeof adapters.trackMotion<"ui_click">>().toEqualTypeOf<
      typeof legacy.trackMotion<"ui_click">
    >();
    // Code typed against the original accepts the adapter's callers and vice versa at call sites.
    expectTypeOf<Legacy["trackMotion"]>().toExtend<Adapters["trackMotion"]>();
  });

  it("send: the same parameters for every event, returns nothing", () => {
    expectTypeOf<typeof adapters.send<"page_view">>().toEqualTypeOf<
      typeof legacy.send<"page_view">
    >();
    expectTypeOf<typeof adapters.send<"ui_click">>().toEqualTypeOf<
      typeof legacy.send<"ui_click">
    >();
    expectTypeOf<Legacy["send"]>().toExtend<Adapters["send"]>();
  });

  it("trackMotion and send as values: they fit the product's event map, not the old generic type", () => {
    // Motion's editorTracking.ts types the sender it installs the old way; B3 retypes it.
    type OldSend = <E extends StudioEvent>(
      event: E,
      properties: EventFields<StudioEvents[E]>,
    ) => unknown;
    type NewSend = <E extends StudioEvent>(event: E, properties: ProductEvents[E]) => unknown;
    expectTypeOf<Adapters["trackMotion"]>().not.toExtend<OldSend>();
    expectTypeOf<Adapters["send"]>().not.toExtend<OldSend>();
    expectTypeOf<Adapters["trackMotion"]>().toExtend<NewSend>();
    expectTypeOf<Adapters["send"]>().toExtend<NewSend>();
    expectTypeOf<Legacy["trackMotion"]>().toExtend<NewSend>();
  });

  it("rejects the calls the originals reject", () => {
    expectTypeOf(rejectedCalls).returns.toBeVoid();
  });
});

/** Never called: each `@ts-expect-error` is an assertion that the call does not type-check. */
function rejectedCalls(): void {
  // @ts-expect-error -- not one of the product's locales
  adapters.useI18n().setLocale("xx");
  // @ts-expect-error -- `element` is required for ui_click
  void adapters.trackMotion("ui_click", { page_name: "home" });
  // @ts-expect-error -- `typo` is not a field of page_view
  void adapters.trackMotion("page_view", { page_name: "home", typo: 1 });
  // @ts-expect-error -- not one of the product's events
  adapters.send("made_up", {});
  // @ts-expect-error -- children are required, as before
  adapters.I18nProvider({});
}
