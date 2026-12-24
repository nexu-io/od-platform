import { createServer } from "node:http";

/** Loopback-only receipt fixture shared by the release and publication script tests. */
export function orbitRequestServer(
  requests: unknown[],
  reply: (count: number) => { status: number; body: unknown },
) {
  return createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        key: request.headers["idempotency-key"],
        contentType: request.headers["content-type"],
        body: JSON.parse(body) as unknown,
      });
      const { status, body: receipt } = reply(requests.length);
      response.writeHead(status).end(Buffer.isBuffer(receipt) ? receipt : JSON.stringify(receipt));
    });
  }).listen(0, "127.0.0.1");
}
