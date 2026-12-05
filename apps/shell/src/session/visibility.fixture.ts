import { vi } from "vitest";

export function observeVisibility() {
  const listen = vi.spyOn(document, "addEventListener");
  return () => {
    const handler = listen.mock.calls.find(([type]) => type === "visibilitychange")?.[1];
    if (typeof handler !== "function") throw new Error("Missing visibility listener");
    handler(new Event("visibilitychange"));
  };
}
