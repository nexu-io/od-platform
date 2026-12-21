import { overlay } from "../../../registry/game-test-overlay.ts";
import { BlockList, isIP } from "node:net";

export function isDnsHostname(host: string) {
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  return (
    host.length <= 253 &&
    /\.[a-z][a-z0-9-]*$/u.test(host) &&
    host.split(".").every((part) => label.test(part))
  );
}

export function proxyRanges(name: string, value: string | undefined) {
  const trusted = new BlockList();
  for (const entry of (value ?? "").split(",")) {
    const [network = "", bits = "", extra] = entry.trim().split("/");
    const family = isIP(network);
    const prefix = Number(bits);
    if (
      !family ||
      network.includes("%") ||
      extra !== undefined ||
      !/^[1-9]\d{0,2}$/u.test(bits) ||
      prefix > (family === 4 ? 32 : 128)
    )
      throw new Error(name + " requires comma-separated IPv4 or IPv6 CIDRs with nonzero prefixes");
    trusted.addSubnet(network, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  return trusted;
}

export function parseCanonicalOrigin(origin: string) {
  if (!/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]+(?::[0-9]+)?$/u.test(origin)) return;
  const url = URL.parse(origin);
  return url?.origin === origin ? url : undefined;
}

export function isMotionMediaOrigin(origin: string) {
  const url = parseCanonicalOrigin(origin);
  return !!url && isDnsHostname(url.hostname) && origin !== overlay.motionStorage;
}
