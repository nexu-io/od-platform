import { expect, it, vi } from "vitest";
import { statisticsConsentApi } from "./statistics-consent.ts";
import { STATISTICS_CONSENT_PATH } from "../../../../registry/statistics-consent.ts";

it("reads authority state instead of local default and only writes an explicit choice", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ granted: false, blocked: false, revision: "fixture" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const api = statisticsConsentApi(send);
  const signal = new AbortController().signal;
  expect(await api.read(signal)).toEqual({ granted: false, blocked: false, revision: "fixture" });
  expect(send).toHaveBeenCalledTimes(1);
  await api.write(false, "fixture", signal);
  expect(send.mock.calls[1]?.[0]).toBe(STATISTICS_CONSENT_PATH);
  expect(send.mock.calls[1]?.[1]).toMatchObject({
    method: "POST",
    headers: { "x-od-statistics-choice": "revoke", "x-od-statistics-revision": "fixture" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  expect(await api.read(signal)).toBeNull();
});

it("does not equate outages, invalid responses, or conflicts with a confirmed choice", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ granted: true }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  const api = statisticsConsentApi(send);
  const signal = new AbortController().signal;
  await expect(api.read(signal)).rejects.toThrow("Statistics consent unavailable");
  await expect(api.read(signal)).rejects.toThrow("Invalid statistics consent response");
  await expect(api.write(true, "fixture", signal)).rejects.toThrow(
    "Statistics consent update not confirmed",
  );
});
