// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellEvent } from "./diagnostics.ts";

const EVENT: ShellEvent = { type: "traversal-without-index", from: "/alpha", to: "/plain" };

/** The module as one kind of build loads it: `diagnostics.ts` reads its flag on load. */
async function build(env: { dev: boolean; diagnostics: boolean }) {
  vi.stubEnv("DEV", env.dev);
  vi.stubEnv("VITE_OD_DIAGNOSTICS", env.diagnostics ? "1" : "");
  vi.resetModules();
  return import("./diagnostics.ts");
}

const logged = () =>
  (window as unknown as { odShellDiagnostics?: { events: ShellEvent[] } }).odShellDiagnostics
    ?.events;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// What the shell let through unchecked (contract §1.2): B2b reports it through tracking@1.
describe("reportUnchecked", () => {
  it("warns in the console in a development build", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { reportUnchecked } = await build({ dev: true, diagnostics: false });
    reportUnchecked(EVENT, "back or forward passed unchecked");
    expect(warn.mock.calls).toEqual([["[od-shell] back or forward passed unchecked"]]);
    expect(logged()).toBeUndefined();
  });

  it("says nothing in a production build", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { reportUnchecked } = await build({ dev: false, diagnostics: false });
    reportUnchecked(EVENT, "back or forward passed unchecked");
    expect(warn).not.toHaveBeenCalled();
    expect(logged()).toBeUndefined();
  });

  // Last: a diagnostics build defines window.odShellDiagnostics, for good.
  it("records the event in a production build with diagnostics", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { reportUnchecked } = await build({ dev: false, diagnostics: true });
    reportUnchecked(EVENT, "back or forward passed unchecked");
    expect(warn).not.toHaveBeenCalled();
    expect(logged()).toEqual([{ ...EVENT, at: expect.any(Number) as number }]);
  });
});
