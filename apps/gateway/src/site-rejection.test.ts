import { afterEach, expect, it, vi } from "vitest";
import { siteRejectionLogger } from "./site-rejection.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("summarizes all rejections by status, reason and hop even after traffic stops", () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const rejected = siteRejectionLogger();
  const failure = { reason: "proxy_chain", hop: "proxy", hop_class: "ipv4" };
  rejected(403, "first", failure);
  rejected(403, "second", { ...failure, hop_class: "ipv6" });
  rejected(400, "third", failure);
  rejected(403, "fourth", { ...failure, hop: "socket" });
  vi.advanceTimersByTime(59_999);
  for (let i = 0; i < 98; i++) rejected(403, "repeat", failure);
  expect(warn).toHaveBeenCalledTimes(4);
  warn.mockClear();
  vi.advanceTimersByTime(1);
  const summary = {
    event: "site_rejection_summary",
    window_ms: 60_000,
    status: 403,
    reason: "proxy_chain",
    hop: "proxy",
    total: 1,
    suppressed: 0,
  };
  expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    { ...summary, total: 100, suppressed: 98 },
    { ...summary, status: 400 },
    { ...summary, hop: "socket" },
  ]);
  expect(vi.getTimerCount()).toBe(0);
  warn.mockClear();
  rejected(403, "next", failure);
  expect(warn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  expect(JSON.parse(String(warn.mock.calls[1]?.[0]))).toEqual(summary);
});

it("continues after a failed summary and resets the next window", () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const rejected = siteRejectionLogger();
  const failure = { reason: "proxy_chain", hop: "proxy", hop_class: "ipv4" };
  rejected(400, "first", failure);
  rejected(403, "second", failure);
  warn.mockClear().mockImplementationOnce(() => {
    throw new Error("summary unavailable");
  });
  expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
  expect(warn).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(warn.mock.calls[1]?.[0]))).toMatchObject({
    event: "site_rejection_summary",
    status: 403,
    total: 1,
  });
  warn.mockClear();
  rejected(400, "next", failure);
  vi.advanceTimersByTime(60_000);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(warn.mock.calls[1]?.[0]))).toMatchObject({
    event: "site_rejection_summary",
    status: 400,
    total: 1,
    suppressed: 0,
  });
  expect(vi.getTimerCount()).toBe(0);
});
