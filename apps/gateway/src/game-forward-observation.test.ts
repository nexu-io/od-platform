import { expect, it, vi } from "vitest";
import { GameForwardObservation } from "./game-forward-observation.ts";

it("keeps the first failure before socket assignment despite later cleanup", () => {
  const observation = new GameForwardObservation();
  observation.fail("downstream_closed");
  observation.assigned(false);
  observation.connect();
  observation.fail("upstream_error");
  expect(observation.fields()).toEqual({
    termination_reason: "downstream_closed",
    upstream_phase: "connecting",
    upstream_socket: "unassigned",
    upstream_retried: false,
    upstream_duration_ms: expect.any(Number),
    upstream_header_wait_ms: null,
  });
});

it("excludes upload time and freezes the wait on the first failure or headers", () => {
  vi.useFakeTimers();
  try {
    for (const end of ["headers", "failure"]) {
      const observation = new GameForwardObservation();
      observation.assigned(true);
      observation.connect();
      vi.advanceTimersByTime(40);
      expect(observation.fields()).toMatchObject({
        upstream_phase: "sending_request",
        upstream_header_wait_ms: null,
      });
      observation.finishUpload();
      vi.advanceTimersByTime(17);
      if (end === "headers") observation.headers();
      else observation.fail("upstream_error");
      vi.advanceTimersByTime(30);
      observation.fail("drain_timeout");
      expect(observation.fields()).toEqual({
        termination_reason: end === "headers" ? "drain_timeout" : "upstream_error",
        upstream_phase: end === "headers" ? "headers_received" : "waiting_headers",
        upstream_socket: "reused",
        upstream_retried: false,
        upstream_duration_ms: 57,
        upstream_header_wait_ms: 17,
      });
    }
  } finally {
    vi.useRealTimers();
  }
});

it("includes the interrupted attempt in time to final headers", () => {
  vi.useFakeTimers();
  try {
    const first = new GameForwardObservation();
    vi.advanceTimersByTime(12);
    first.fail("upstream_error");
    const retry = new GameForwardObservation(first);
    retry.connect();
    retry.finishUpload();
    vi.advanceTimersByTime(23);
    retry.headers();
    vi.advanceTimersByTime(100);
    expect(retry.fields()).toMatchObject({
      upstream_retried: true,
      upstream_duration_ms: 35,
      upstream_header_wait_ms: 23,
      termination_reason: null,
    });
  } finally {
    vi.useRealTimers();
  }
});
