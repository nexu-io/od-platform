import { readFileSync } from "node:fs";
import { get } from "node:https";
import type { APIRequestContext } from "@playwright/test";

interface ExistingSession {
  origin: string;
  authorization: string;
  sessionId: string;
  cookie?: string;
}

export async function openEventStream(endpoint: URL, headers: Record<string, string>) {
  const ready = Promise.withResolvers<boolean>();
  let streamOpen = false;
  let received = false;
  const stream = get(
    endpoint,
    { headers: { ...headers, Accept: "text/event-stream" } },
    (response) => {
      streamOpen =
        response.statusCode === 200 &&
        Boolean(response.headers["content-type"]?.startsWith("text/event-stream"));
      ready.resolve(streamOpen);
      response.on("data", () => {
        received = true;
      });
      response.on("end", () => {
        streamOpen = false;
      });
      response.on("error", () => {
        streamOpen = false;
      });
      response.on("close", () => {
        streamOpen = false;
      });
    },
  );
  stream.on("error", () => {
    streamOpen = false;
    ready.resolve(false);
  });
  const timeout = setTimeout(() => ready.resolve(false), 20_000);
  if (!(await ready.promise)) {
    clearTimeout(timeout);
    stream.destroy();
    throw new Error("Expected event stream could not be opened");
  }
  clearTimeout(timeout);
  return {
    alive: () => streamOpen,
    received: () => received,
    close: () => stream.destroy(),
  };
}

export async function openMcpProbe(
  request: APIRequestContext,
  origin: string,
  sessionFile: string,
) {
  let session: ExistingSession;
  try {
    session = JSON.parse(readFileSync(sessionFile, "utf8")) as ExistingSession;
    if (
      session.origin !== origin ||
      !session.authorization.startsWith("Bearer ") ||
      !session.sessionId
    ) {
      throw new Error("Invalid session");
    }
  } catch {
    throw new Error("Provide an existing authorized MCP session scoped to this exact origin");
  }
  const headers = {
    Authorization: session.authorization,
    "Mcp-Session-Id": session.sessionId,
    ...(session.cookie ? { Cookie: session.cookie } : {}),
    Accept: "application/json, text/event-stream",
  };
  const endpoint = new URL("/mcp", origin);
  const stream = await openEventStream(endpoint, headers);
  let id = 0;
  return {
    async pulse() {
      try {
        const response = await request.post(endpoint.href, {
          headers,
          data: { jsonrpc: "2.0", id: ++id, method: "tools/list", params: {} },
          maxRedirects: 0,
          timeout: 20_000,
        });
        const text = await response.text();
        const data = text.startsWith("{")
          ? text
          : text
              .split("\n")
              .find((line) => line.startsWith("data: "))
              ?.slice(6);
        const parsed = JSON.parse(data ?? "{}") as { result?: { tools?: unknown[] } };
        return (
          stream.alive() &&
          stream.received() &&
          response.status() === 200 &&
          response.headers()["mcp-session-id"] === session.sessionId &&
          Boolean(parsed.result?.tools?.length)
        );
      } catch {
        throw new Error("MCP tools/list probe failed");
      }
    },
    close() {
      stream.close();
    },
  };
}
