import { readFileSync } from "node:fs";
import type { HostOffer } from "@opendesignai/contracts";

export interface ShellMeta {
  devRuntimeVersion: string;
  contractsVersion: string;
  contractIndexSha256?: string;
  sdkVersion?: string;
  offer: HostOffer;
  offerWithProductService: HostOffer;
}

export function readShellMeta(): ShellMeta {
  return JSON.parse(
    readFileSync(new URL("./shell-meta.json", import.meta.url), "utf8"),
  ) as ShellMeta;
}
