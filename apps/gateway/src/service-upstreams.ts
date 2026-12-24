import { BlockList, isIP } from "node:net";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";

const internal = new BlockList();
internal.addSubnet("127.0.0.0", 8);
internal.addSubnet("10.0.0.0", 8);
internal.addSubnet("172.16.0.0", 12);
internal.addSubnet("192.168.0.0", 16);
internal.addAddress("::1", "ipv6");
internal.addSubnet("fc00::", 7, "ipv6");

function serviceHost(host: string) {
  const address = host.replace(/^\[|\]$/gu, "");
  if (isIP(address)) return internal.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
  const labels = host.split(".");
  return (
    (labels.length === 1 || host.endsWith(".svc") || host.endsWith(".svc.cluster.local")) &&
    host.length <= 253 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
  );
}

function serviceOrigin(name: string, value: string | undefined) {
  if (value === undefined) return;
  const url = URL.parse(value);
  if (
    !url ||
    !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[1-9]\d{0,4})?\/?$/iu.test(value) ||
    !serviceHost(url.hostname)
  )
    throw new Error(name + " requires an internal HTTP(S) service origin");
  return url;
}

export function readServiceUpstreams(env: NodeJS.ProcessEnv) {
  const design = serviceOrigin("OD_DESIGN_UPSTREAM_URL", env.OD_DESIGN_UPSTREAM_URL);
  const opentv = serviceOrigin("OD_OPENTV_UPSTREAM_URL", env.OD_OPENTV_UPSTREAM_URL);
  if (design || opentv) return { design, opentv };
}

export function upstreamTransport(upstream: URL) {
  const secure = upstream.protocol === "https:";
  const hostname = upstream.hostname.replace(/^\[|\]$/gu, "");
  return {
    upstream,
    secure,
    send: secure ? httpsRequest : httpRequest,
    servername: isIP(hostname) ? "" : hostname,
    // Retire free sockets before the five-second cutoff even without a Keep-Alive hint.
    agent: new (secure ? HttpsAgent : HttpAgent)({ keepAlive: true, timeout: 3_000 }),
  };
}
