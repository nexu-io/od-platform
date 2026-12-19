import { testServices } from "./rehearsal.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { AsyncLocalStorage } from "node:async_hooks";
import type { GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { proxyHeader } from "./game-full-site.ts";

export function clientScope(options: GatewayOptions, origin: URL) {
  const client = new AsyncLocalStorage<string>();
  const send = options.fetch ?? fetchWithHost;
  const scoped: GatewayOptions = {
    ...options,
    fetch(request, stream) {
      const ip = client.getStore();
      if (!ip) throw new Error("Missing trusted client");
      const headers = request.headers;
      const country = options.mount?.testOverlay && headers.get("cf-ipcountry");
      for (const key of Array.from(headers.keys()))
        if (proxyHeader(key) || key.startsWith("cf-")) headers.delete(key);
      if (country && /^[A-Z]{2}$/u.test(country)) headers.set("cf-ipcountry", country);
      if (
        options.studioOrigin &&
        new URL(request.url).origin ===
          (options.deployment === "test"
            ? testServices(options.testTarget).service
            : services.service)
      )
        headers.set("x-od-public-origin", origin.origin);
      headers.set("host", origin.host);
      headers.set("x-forwarded-host", origin.host);
      headers.set("x-forwarded-proto", "https");
      headers.set("x-forwarded-port", "443");
      headers.set("x-real-ip", ip);
      headers.set("x-forwarded-for", ip);
      return send(request, stream);
    },
  };
  return { client, scoped };
}
