import { expect, it, vi } from "vitest";
import { startSentry } from "./sentry.ts";

it("removes inherited scope attributes from the final RUM envelope", async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response("{}"));
  vi.stubGlobal("fetch", transport);
  try {
    const sdk = await startSentry({ dsn: "http://fixture@localhost:1/42" }, () => true);
    expect(sdk).toBeDefined();
    sdk?.getGlobalScope().setAttribute("scope_probe", "private-value");
    sdk?.getGlobalScope().setAttribute("country", "private-country");
    sdk?.getGlobalScope().setAttribute("sentry.release", "private-release");
    sdk?.setUser({ id: "private-user" });
    sdk?.metrics.count("od.shell.preload_error", 1, { attributes: { unsaved: true } });
    await sdk?.flush(1_000);
    expect(transport).toHaveBeenCalledOnce();
    const envelope = String(transport.mock.calls[0]?.[1]?.body);
    expect(envelope).toContain('"unsaved":{"value":true,"type":"boolean"}');
    expect(envelope).not.toMatch(/private-|scope_probe|user\.id/);
    sdk?.getGlobalScope().removeAttribute("scope_probe");
    sdk?.getGlobalScope().removeAttribute("country");
    sdk?.getGlobalScope().removeAttribute("sentry.release");
    sdk?.setUser(null);
    await sdk?.close(1_000);
  } finally {
    vi.unstubAllGlobals();
  }
});
