import { Window } from "happy-dom";
import type { RouteReport } from "./route-worker.ts";

const MAX_DIAGNOSTICS = 100;
const MAX_URL_LENGTH = 2048;
const MAX_METHOD_LENGTH = 32;

export function createOfflineWindow(route: string) {
  const diagnostics: RouteReport["diagnostics"] = [];
  function record(method: string, target: URL) {
    if (diagnostics.length >= MAX_DIAGNOSTICS) return;
    const url = ["http:", "https:", "ws:", "wss:"].includes(target.protocol)
      ? target.origin + target.pathname
      : target.protocol;
    diagnostics.push({
      severity: "info",
      method: method.slice(0, MAX_METHOD_LENGTH),
      url: url.slice(0, MAX_URL_LENGTH),
    });
  }

  function offlineResponse({ method, url }: { method: string; url: string }) {
    record(method, new URL(url));
    return {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "X-OD-App-Check": "offline" },
    };
  }
  const window = new Window({
    url: "http://localhost" + route,
    settings: {
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ request, window: view }) =>
            new view.Response(null, offlineResponse(request)),
          beforeSyncRequest({ request, window: view }) {
            const response = offlineResponse(request);
            return {
              ...response,
              headers: new view.Headers(response.headers),
              ok: false,
              redirected: false,
              url: request.url,
              body: Buffer.alloc(0),
            };
          },
        },
      },
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  // happy-dom ignores init overrides when fetch receives a Request.
  const fetch = window.fetch.bind(window);
  window.fetch = async (input, init) =>
    input instanceof window.Request && init
      ? fetch(new window.Request(input, init))
      : fetch(input, init);

  window.navigator.sendBeacon = (url) => {
    record("POST", new URL(url, window.location.href));
    return false;
  };

  class WebSocket extends window.EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = WebSocket.CONNECTING;
    readonly OPEN = WebSocket.OPEN;
    readonly CLOSING = WebSocket.CLOSING;
    readonly CLOSED = WebSocket.CLOSED;
    readonly url: string;
    readyState: number = WebSocket.CONNECTING;

    constructor(url: string) {
      super();
      const target = new URL(url, window.location.href);
      if (target.protocol === "http:") target.protocol = "ws:";
      if (target.protocol === "https:") target.protocol = "wss:";
      this.url = target.href;
      record("WebSocket", target);
      queueMicrotask(() => {
        this.readyState = WebSocket.CLOSED;
        this.dispatchEvent(new window.Event("error"));
        this.dispatchEvent(new window.CloseEvent("close", { code: 1006 }));
      });
    }

    close() {
      if (this.readyState === WebSocket.CONNECTING) this.readyState = WebSocket.CLOSING;
    }

    send() {
      if (this.readyState === WebSocket.CONNECTING)
        throw new window.DOMException("WebSocket is connecting", "InvalidStateError");
    }
  }

  class EventSource extends window.EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly CONNECTING = EventSource.CONNECTING;
    readonly OPEN = EventSource.OPEN;
    readonly CLOSED = EventSource.CLOSED;
    readonly url: string;
    readyState: number = EventSource.CONNECTING;

    constructor(url: string) {
      super();
      const target = new URL(url, window.location.href);
      this.url = target.href;
      record("EventSource", target);
      queueMicrotask(() => {
        if (this.readyState === EventSource.CLOSED) return;
        this.close();
        this.dispatchEvent(new window.Event("error"));
      });
    }

    close() {
      this.readyState = EventSource.CLOSED;
    }
  }

  return { window: Object.assign(window, { WebSocket, EventSource }), diagnostics };
}
