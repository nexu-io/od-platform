import { afterEach, expect, it, vi } from "vitest";
import { shellFetch, subscribeReleaseMismatch } from "./fetch.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reports a release mismatch without rejecting the request if an observer throws", async () => {
  const before = `sha256:${"a".repeat(64)}`;
  const after = `sha256:${"b".repeat(64)}`;
  const origin = "https://shell.test";
  vi.stubGlobal("document", { baseURI: origin, querySelector: () => ({ content: before }) });
  vi.stubGlobal("window", { location: { origin } });
  const response = new Response(null, { status: 201, headers: { "x-od-release": after } });
  const send = vi.fn<typeof fetch>(async () => response);
  vi.stubGlobal("fetch", send);

  const failed = vi.fn<() => void>(() => {
    throw new Error("Observer failed");
  });
  const next = vi.fn<() => void>();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const unsubscribeFailed = subscribeReleaseMismatch(failed);
  const unsubscribeNext = subscribeReleaseMismatch(next);
  try {
    const init = { method: "POST", body: "saved" };
    await expect(shellFetch("/save", init)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith("/save", {
      ...init,
      mode: "same-origin",
      headers: new Headers({ "x-od-release": before }),
    });
    expect(failed).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    await expect(shellFetch("https://other.test/save", init)).resolves.toBe(response);
    expect(send).toHaveBeenLastCalledWith("https://other.test/save", init);
    expect(next).toHaveBeenCalledOnce();
  } finally {
    unsubscribeFailed();
    unsubscribeNext();
  }
});
