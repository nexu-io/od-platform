import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { finished } from "node:stream/promises";

export const gatewayProfile = { concurrency: 8, batches: 8 };

export async function readGatewayProbe(path: string) {
  const socket = createConnection({ path: resolve(path) });
  socket.setEncoding("utf8");
  socket.setTimeout(4_000, () => socket.destroy(new Error("Gateway probe timed out")));
  let data = "";
  for await (const chunk of socket) data += String(chunk);
  const result = JSON.parse(data) as { pid: number; cpuUs: number; rssBytes: number } | null;
  if (
    !result ||
    typeof result !== "object" ||
    ![result.pid, result.cpuUs, result.rssBytes].every(Number.isSafeInteger) ||
    result.pid <= 0 ||
    result.cpuUs < 0 ||
    result.rssBytes <= 0
  ) {
    throw new Error("Invalid gateway probe response");
  }
  return result;
}

export async function measureGateway(url: string, socketPath: string) {
  const { concurrency, batches } = gatewayProfile;
  const get = new URL(url).protocol === "https:" ? httpsGet : httpGet;
  async function requestDocument() {
    const response = await new Promise<IncomingMessage>((onResponse, reject) => {
      get(
        url,
        {
          headers: {
            Accept: "text/html",
            "Accept-Language": "en-US",
            "Accept-Encoding": "gzip, deflate",
          },
          signal: AbortSignal.timeout(30_000),
        },
        onResponse,
      ).on("error", reject);
    });
    response.resume();
    await finished(response, { cleanup: true });
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      throw new Error(`Gateway document request returned HTTP ${status}`);
    }
  }
  const batch = () => Promise.all(Array.from({ length: concurrency }, requestDocument));
  await batch();
  const before = await readGatewayProbe(socketPath);
  let peakRssBytes = before.rssBytes;
  let after = before;
  for (let index = 0; index < batches; index++) {
    await batch();
    after = await readGatewayProbe(socketPath);
    if (after.pid !== before.pid || after.cpuUs < before.cpuUs) {
      throw new Error("Gateway probe process changed during sampling");
    }
    peakRssBytes = Math.max(peakRssBytes, after.rssBytes);
  }
  const requests = concurrency * batches;
  return {
    pid: before.pid,
    requests,
    cpuMsPerDocument: (after.cpuUs - before.cpuUs) / requests / 1_000,
    peakRssBytes,
  };
}
