import { ServerResponse, STATUS_CODES, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { beginSiteRequest } from "./request-observation.ts";

const active = new WeakMap<Duplex, ServerResponse>();

export function identifySiteError(
  request: IncomingMessage,
  response: ServerResponse,
  egress?: boolean | null,
) {
  const log = beginSiteRequest(request, response, egress);
  response.setHeader("X-OD-Request-Id", log.requestId);
  response.once("finish", () => log.record(response.statusCode));
}

export class SiteResponse extends ServerResponse {
  constructor(...args: ConstructorParameters<typeof ServerResponse>) {
    super(...args);
    const [request] = args;
    // Node rejects a missing Host before emitting the request event.
    if (request.httpVersion === "1.1" && request.headers.host === undefined)
      identifySiteError(request, this);
  }

  override assignSocket(socket: Socket) {
    super.assignSocket(socket);
    active.set(socket, this);
  }

  override detachSocket(socket: Socket) {
    active.delete(socket);
    super.detachSocket(socket);
  }
}

export function rawSiteError(status: number, request?: IncomingMessage, egress?: boolean | null) {
  const log = beginSiteRequest(request, undefined, egress);
  log.record(status);
  return `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nX-OD-Request-Id: ${log.requestId}\r\n\r\n`;
}

function siteClientError(error: NodeJS.ErrnoException, socket: Duplex) {
  // Mirror Node's clientError defaults, including the guard against appending to a response.
  if (socket.writable && !active.get(socket)?.headersSent) {
    const status =
      error.code === "HPE_HEADER_OVERFLOW"
        ? 431
        : error.code === "HPE_CHUNK_EXTENSIONS_OVERFLOW"
          ? 413
          : error.code === "ERR_HTTP_REQUEST_TIMEOUT"
            ? 408
            : 400;
    socket.write(rawSiteError(status));
  }
  socket.destroy(error);
}

export function attachSiteErrors(server: Server) {
  server.on("clientError", siteClientError);
  server.on("checkExpectation", (request, response) => {
    identifySiteError(request, response);
    response.writeHead(417).end();
  });
}
