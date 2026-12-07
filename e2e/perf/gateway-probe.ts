import { createServer } from "node:net";
import { resolve } from "node:path";
import { perfGatewaySocket } from "../env.ts";

if (!perfGatewaySocket) throw new Error("Set OD_PERF_GATEWAY_SOCKET to an unused Unix socket path");

const server = createServer((socket) => {
  socket.on("error", () => socket.destroy());
  const { user, system } = process.cpuUsage();
  socket.end(
    JSON.stringify({ pid: process.pid, cpuUs: user + system, rssBytes: process.memoryUsage.rss() }),
  );
});
server.listen({ path: resolve(perfGatewaySocket) }).unref();
