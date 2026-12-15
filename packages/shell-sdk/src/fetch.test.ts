import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const before = `sha256:${"a".repeat(64)}`;
const after = `sha256:${"b".repeat(64)}`;
const origin = "https://shell.test";

let sdk: typeof import("./fetch.ts");

function stubDocument(digest: string | undefined) {
  vi.stubGlobal("document", {
    baseURI: `${origin}/app/`,
    querySelector: (selector: string) =>
      selector === 'meta[name="od-release"]' && digest !== undefined ? { content: digest } : null,
  });
}

function stubResponse(release?: string) {
  const response = new Response(null, {
    status: 201,
    headers: release === undefined ? {} : { "x-od-release": release },
  });
  const send = vi.fn<typeof fetch>(async () => response);
  vi.stubGlobal("fetch", send);
  return { response, send };
}

beforeEach(async () => {
  vi.stubGlobal(Symbol.for("od.shell.release.v1"), undefined);
  vi.resetModules();
  sdk = await import("./fetch.ts");
  stubDocument(before);
  vi.stubGlobal("window", { location: { origin } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("release mismatch lifecycle", () => {
  it("shares a mismatch with independent bundles in the same document", async () => {
    vi.resetModules();
    const main = await import("./fetch.ts");
    expect(main.shellFetch).not.toBe(sdk.shellFetch);
    const active = vi.fn<() => void>();
    const stop = main.subscribeReleaseMismatch(active);
    stubResponse(after);
    await sdk.shellFetch("/startup");
    expect(active).toHaveBeenCalledOnce();
    stop();
    const late = vi.fn<() => void>();
    main.subscribeReleaseMismatch(late)();
    expect(late).toHaveBeenCalledOnce();
    await sdk.shellFetch("/next");
    expect(active).toHaveBeenCalledOnce();
    expect(late).toHaveBeenCalledOnce();
  });

  it("keeps the document release on requests after the active release changes", async () => {
    const { response, send } = stubResponse(after);
    const listener = vi.fn<() => void>();
    const unsubscribe = sdk.subscribeReleaseMismatch(listener);
    expect(listener).not.toHaveBeenCalled();

    const init = { method: "POST", body: "saved" };
    await expect(sdk.shellFetch("/save", init)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith("/save", {
      ...init,
      mode: "same-origin",
      headers: new Headers({ "x-od-release": before }),
    });
    expect(listener).toHaveBeenCalledOnce();

    await expect(sdk.shellFetch("/save", init)).resolves.toBe(response);
    expect(send).toHaveBeenLastCalledWith("/save", {
      ...init,
      mode: "same-origin",
      headers: new Headers({ "x-od-release": before }),
    });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it.each([before, undefined, "", "invalid-release"])(
    "does not notify or remember a mismatch for response release %s",
    async (release) => {
      const listener = vi.fn<() => void>();
      const unsubscribe = sdk.subscribeReleaseMismatch(listener);
      const { response } = stubResponse(release);
      await expect(sdk.shellFetch("/save")).resolves.toBe(response);
      expect(listener).not.toHaveBeenCalled();
      unsubscribe();

      const late = vi.fn<() => void>();
      sdk.subscribeReleaseMismatch(late)();
      expect(late).not.toHaveBeenCalled();
    },
  );

  it("replays a startup mismatch to late observers even after a matching response", async () => {
    stubResponse(after);
    await sdk.shellFetch("/startup");
    stubResponse(before);
    await sdk.shellFetch("/save");

    const late = vi.fn<() => void>();
    const unsubscribe = sdk.subscribeReleaseMismatch(late);
    expect(late).toHaveBeenCalledOnce();

    stubResponse(after);
    await sdk.shellFetch("/save");
    expect(late).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("unsubscribes only the selected observer and keeps the remaining observers active", async () => {
    stubResponse(after);
    const removed = vi.fn<() => void>();
    const remaining = vi.fn<() => void>();
    const unsubscribeRemoved = sdk.subscribeReleaseMismatch(removed);
    const unsubscribeRemaining = sdk.subscribeReleaseMismatch(remaining);
    unsubscribeRemoved();
    unsubscribeRemoved();
    await sdk.shellFetch("/save");
    expect(removed).not.toHaveBeenCalled();
    expect(remaining).toHaveBeenCalledOnce();

    unsubscribeRemaining();
    await sdk.shellFetch("/save");
    expect(remaining).toHaveBeenCalledOnce();
  });

  it("isolates failing observers during both fetch and late subscription", async () => {
    const { response } = stubResponse(after);
    const failed = vi.fn<() => void>(() => {
      throw new Error("Observer failed");
    });
    const next = vi.fn<() => void>();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unsubscribeFailed = sdk.subscribeReleaseMismatch(failed);
    const unsubscribeNext = sdk.subscribeReleaseMismatch(next);

    await expect(sdk.shellFetch("/save")).resolves.toBe(response);
    expect(failed).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    unsubscribeFailed();
    unsubscribeNext();

    const unsubscribeLate = sdk.subscribeReleaseMismatch(failed);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
    unsubscribeLate();
  });
});

describe("release header forwarding", () => {
  it("uses the Request headers and does not mutate the caller's Request", async () => {
    const { response, send } = stubResponse(before);
    const request = new Request(`${origin}/save`, {
      method: "POST",
      body: "saved",
      headers: { "content-type": "text/plain", "x-od-release": after },
    });
    await expect(sdk.shellFetch(request)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith(request, {
      headers: new Headers({ "content-type": "text/plain", "x-od-release": before }),
      mode: "same-origin",
    });
    expect(request.headers.get("x-od-release")).toBe(after);
    expect(request.bodyUsed).toBe(false);
  });

  it("honors init overrides of Request headers and mode", async () => {
    const { response, send } = stubResponse(before);
    const request = new Request(`${origin}/save`, {
      mode: "no-cors",
      headers: { accept: "text/plain" },
    });
    const headers = new Headers({ accept: "application/json", "x-od-release": after });
    const init = { headers, mode: "cors" } as const;
    await expect(sdk.shellFetch(request, init)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith(request, {
      headers: new Headers({ accept: "application/json", "x-od-release": before }),
      mode: "same-origin",
    });
    expect(headers.get("x-od-release")).toBe(after);
  });

  it("forwards a same-origin URL object", async () => {
    const { response, send } = stubResponse(before);
    const url = new URL("/save", origin);
    await expect(sdk.shellFetch(url)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith(url, {
      headers: new Headers({ "x-od-release": before }),
      mode: "same-origin",
    });
  });

  it.each([undefined, "", "invalid-release"])(
    "passes through unmarked documents (meta content %s)",
    async (digest) => {
      stubDocument(digest);
      const { response, send } = stubResponse(after);
      const init = { method: "POST", body: "saved" };
      const listener = vi.fn<() => void>();
      const unsubscribe = sdk.subscribeReleaseMismatch(listener);
      await expect(sdk.shellFetch("/save", init)).resolves.toBe(response);
      expect(send).toHaveBeenCalledExactlyOnceWith("/save", init);
      expect(listener).not.toHaveBeenCalled();
      unsubscribe();
    },
  );

  it("passes through in a non-document environment", async () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("window", undefined);
    const { response, send } = stubResponse(after);
    await expect(sdk.shellFetch("/save")).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith("/save", undefined);
  });

  it.each(["https://other.test/save", "https://["])(
    "passes through a cross-origin or unparseable URL (%s) without notifying",
    async (url) => {
      const { response, send } = stubResponse(after);
      const init = { method: "POST", body: "saved" };
      const listener = vi.fn<() => void>();
      const unsubscribe = sdk.subscribeReleaseMismatch(listener);
      await expect(sdk.shellFetch(url, init)).resolves.toBe(response);
      expect(send).toHaveBeenCalledExactlyOnceWith(url, init);
      expect(listener).not.toHaveBeenCalled();
      unsubscribe();
    },
  );

  it("passes through no-cors from either Request or init without notifying", async () => {
    const { response, send } = stubResponse(after);
    const listener = vi.fn<() => void>();
    const unsubscribe = sdk.subscribeReleaseMismatch(listener);
    const request = new Request(`${origin}/save`, { mode: "no-cors" });
    await expect(sdk.shellFetch(request)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith(request, undefined);
    const override = { mode: "no-cors" } as const;
    const corsRequest = new Request(`${origin}/save`, { mode: "cors" });
    await expect(sdk.shellFetch(corsRequest, override)).resolves.toBe(response);
    expect(send).toHaveBeenLastCalledWith(corsRequest, override);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
