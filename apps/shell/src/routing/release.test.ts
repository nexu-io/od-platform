import { expect, it, vi } from "vitest";
import type { Shell } from "../shell.ts";
import { watchReleaseMismatch } from "./release.ts";

const sdk = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock("@opendesignai/shell-sdk", () => ({
  subscribeReleaseMismatch(listener: () => void) {
    sdk.listeners.add(listener);
    return () => sdk.listeners.delete(listener);
  },
}));

function detect() {
  for (const listener of sdk.listeners) listener();
}

it("defers a release reload while a product has unsaved changes and rate-limits across documents", () => {
  const reload = vi.fn<() => void>();
  const report = vi.fn<() => void>();
  const win = { location: { reload } } as unknown as Window;
  let href = "/product/editor";
  let unsaved = true;
  let previous: string | null = null;
  let onNavigate: (() => void) | undefined;
  const shell = {
    history: {
      href: () => href,
      subscribe(listener: () => void) {
        onNavigate = listener;
        return () => {
          onNavigate = undefined;
        };
      },
    },
    sessions: { mounted: () => "product" },
    guards: { get: () => (unsaved ? { message: "Draft" } : null) },
    storage: {
      get: () => previous,
      set: (_key: string, value: string) => (previous = value),
    },
  } as unknown as Shell;
  const navigate = (route: string) => {
    href = route;
    onNavigate?.();
  };

  const dispose = watchReleaseMismatch(shell, report, win);
  detect();
  detect();
  expect(report).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  navigate("/product/preview");
  expect(reload).not.toHaveBeenCalled();
  unsaved = false;
  navigate("/product/preview");
  expect(reload).not.toHaveBeenCalled();
  navigate("/product/explore");
  expect(reload).toHaveBeenCalledOnce();
  dispose();

  const disposeReplacement = watchReleaseMismatch(shell, report, win);
  detect();
  navigate("/product/home");
  expect(reload).toHaveBeenCalledOnce();
  disposeReplacement();
});
