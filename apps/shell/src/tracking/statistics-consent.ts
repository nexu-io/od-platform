import { isPlainObject } from "@opendesignai/contracts";
import { shellFetch } from "@opendesignai/shell-sdk";
import {
  STATISTICS_CONSENT_PATH,
  type StatisticsConsentStatus,
} from "../../../../registry/statistics-consent.ts";

export function statisticsConsentApi(request = shellFetch, prefix = "") {
  async function read(signal: AbortSignal): Promise<StatisticsConsentStatus | null> {
    const response = await request(prefix + STATISTICS_CONSENT_PATH, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Statistics consent unavailable");
    const value: unknown = await response.json();
    if (
      !isPlainObject(value) ||
      typeof value.granted !== "boolean" ||
      typeof value.blocked !== "boolean" ||
      typeof value.revision !== "string" ||
      !/^[A-Za-z0-9_.-]{1,256}$/u.test(value.revision)
    )
      throw new Error("Invalid statistics consent response");
    return { granted: value.granted, blocked: value.blocked, revision: value.revision };
  }

  async function write(granted: boolean, revision: string, signal: AbortSignal) {
    const response = await request(prefix + STATISTICS_CONSENT_PATH, {
      method: "POST",
      headers: {
        "x-od-statistics-choice": granted ? "grant" : "revoke",
        "x-od-statistics-revision": revision,
      },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    });
    if (response.status !== 204) throw new Error("Statistics consent update not confirmed");
  }

  return { read, write };
}
