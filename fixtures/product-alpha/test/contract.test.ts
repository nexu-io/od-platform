// @vitest-environment happy-dom
/**
 * Alpha runs the contract check a real product runs in its CI (docs/contract.md §5), also with
 * a slow `mount()`: the shell's browser tests rely on alpha leaving nothing behind.
 */
import { assertContract, checkProduct } from "@opendesignai/contracts/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../open-design.json" with { type: "json" };

/** React and the router settle over a few macrotasks. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("alpha", () => {
  it.each([
    ["mounts at once", "/alpha"],
    ["mounts after a delay", "/alpha?mountDelay=30"],
  ])("honours the platform contract when it %s", async (_case, url) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    window.history.replaceState(null, "", url);
    const report = await checkProduct({
      manifest,
      load: () => import("../src/app.tsx"),
      settle,
      exercise: async ({ element }) => {
        element.querySelector<HTMLButtonElement>('[data-testid="alpha-open-beta"]')?.click();
        await settle();
      },
    });
    assertContract(report);
    const navigations = report.calls.filter(
      (call) =>
        call.kind === "invoke" && call.capability === "chrome@1" && call.method === "navigate",
    );
    expect(navigations).toMatchObject([{ params: { to: "/beta/settings" }, result: { ok: true } }]);
  });
});
