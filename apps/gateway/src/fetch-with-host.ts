import { RELEASE_HEADER } from "../../../registry/release.ts";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

// Node's fetch replaces Host with the upstream URL's authority.
export function fetchWithHost(
  request: Request,
  stream?: { progress: () => void },
): Promise<Response> {
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const send = secure ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const upstream = send(
      url,
      {
        method: request.method,
        signal: request.signal,
        headers: { ...Object.fromEntries(request.headers), "accept-encoding": "identity" },
        ...(secure && { servername: isIP(hostname) ? "" : hostname }),
      },
      (response) => {
        try {
          const status = response.statusCode ?? 502;
          const headers = new Headers();
          for (const [name, values] of Object.entries(response.headersDistinct)) {
            for (const value of values ?? []) headers.append(name, value);
          }
          const empty = request.method === "HEAD" || [204, 205, 304].includes(status);
          const options = stream ? { strategy: { highWaterMark: 1 } } : undefined;
          const body = empty
            ? null
            : (Readable.toWeb(response, options) as ReadableStream<Uint8Array>);
          if (empty) response.resume();
          resolve(
            new Response(body, { status, headers, statusText: response.statusMessage ?? "" }),
          );
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    );
    upstream.once("error", reject);
    if (request.body) {
      const body = Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>);
      if (stream) {
        const { progress } = stream;
        body.on("data", progress);
        upstream.once("finish", progress);
        upstream.once("response", () => {
          body.off("data", progress);
          upstream.off("finish", progress);
        });
      }
      body.once("error", (error) => upstream.destroy(error));
      upstream.once("close", () => body.destroy());
      body.pipe(upstream);
    } else {
      upstream.end();
    }
  });
}

export function setForwardedHeaders(
  headers: Headers,
  incoming: URL,
  remoteAddress: string | undefined,
) {
  const forwardedNames = [...headers.keys()].filter((name) => name.startsWith("x-forwarded-"));
  for (const name of forwardedNames) headers.delete(name);
  headers.delete("forwarded");
  headers.delete(RELEASE_HEADER);
  if (incoming.pathname === "/mcp") headers.set("host", incoming.host);
  else headers.delete("host");
  if (remoteAddress) headers.set("x-forwarded-for", remoteAddress);
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.slice(0, -1));
  headers.set("x-forwarded-port", incoming.port || (incoming.protocol === "https:" ? "443" : "80"));
}
