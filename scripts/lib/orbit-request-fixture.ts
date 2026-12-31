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

export function gatewayBuildMismatches(env: { VERIFIED_BUILD: string; DIGEST: string }) {
  return [
    { VERIFIED_BUILD: "" },
    { VERIFIED_BUILD: env.VERIFIED_BUILD.replace(env.DIGEST, "sha256:" + "f".repeat(64)) },
    { VERIFIED_BUILD: env.VERIFIED_BUILD.replace("gateway-release", "production-gateway") },
    { GITHUB_SHA: "c".repeat(40) },
    { GITHUB_RUN_ID: "43" },
    { GITHUB_RUN_ATTEMPT: "1" },
    { GITHUB_WORKFLOW_REF: "other" },
    { GITHUB_REPOSITORY_ID: "1" },
  ];
}
