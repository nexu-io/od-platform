interface Limits {
  concurrencyLimit: number;
  queueLimit: number;
  queueTimeoutMs: number;
}

type ArchiveFailure = "saturated" | "queue_timeout" | "aborted";

export interface ArchiveObservation {
  enqueued: boolean;
  wait_ms: number;
  active: number;
  queue_depth: number;
  flight_started: boolean;
  coalesced: boolean;
}

export interface ArchiveReader {
  request: Request;
  respond: (response: Response) => void;
  release: () => void;
  report: (outcome: string) => void;
  start: (at: number, ownsFlight: boolean) => void;
}

export interface ArchiveFlight {
  path: string;
  readers: Set<ArchiveReader>;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

export function archiveScheduler(
  limits: Limits,
  serve: (flight: ArchiveFlight, close: () => void) => Promise<void>,
  unavailable: () => Response,
  report: (outcome: string, observation: ArchiveObservation) => void,
) {
  const joinable = new Map<string, ArchiveFlight>();
  const queue: ArchiveFlight[] = [];
  let active = 0;
  let outstanding = 0;
  let queued = 0;

  function snapshot(): ArchiveObservation {
    return {
      enqueued: false,
      wait_ms: 0,
      active,
      queue_depth: queued,
      flight_started: false,
      coalesced: false,
    };
  }

  function reject(outcome: ArchiveFailure) {
    report(outcome, snapshot());
    return Promise.resolve(unavailable());
  }

  function close(flight: ArchiveFlight) {
    if (joinable.get(flight.path) === flight) joinable.delete(flight.path);
  }

  function drain() {
    while (active < limits.concurrencyLimit && queue.length) {
      const flight = queue.shift()!;
      clearTimeout(flight.timer);
      delete flight.timer;
      queued -= flight.readers.size;
      active += 1;
      const startedAt = performance.now();
      let ownsFlight = true;
      for (const reader of flight.readers) {
        reader.start(startedAt, ownsFlight);
        ownsFlight = false;
      }
      void serve(flight, () => close(flight)).finally(() => {
        close(flight);
        active -= 1;
        drain();
      });
    }
  }

  function enqueue(flight: ArchiveFlight) {
    flight.timer = setTimeout(() => {
      for (const reader of flight.readers) {
        reader.report("queue_timeout");
        reader.respond(unavailable());
        reader.release();
      }
    }, limits.queueTimeoutMs);
    queue.push(flight);
    drain();
  }

  return (request: Request, path: string): Promise<Response> => {
    if (request.signal.aborted) return reject("aborted");
    if (outstanding >= limits.concurrencyLimit + limits.queueLimit) {
      return reject("saturated");
    }
    const existing = joinable.get(path);
    const waiting = existing ? existing.timer !== undefined : active >= limits.concurrencyLimit;
    if (waiting && queued >= limits.queueLimit) {
      return reject("saturated");
    }
    const flight: ArchiveFlight = existing ?? {
      path,
      readers: new Set(),
      controller: new AbortController(),
    };
    // Sample post-admission counts before a synchronous S3 failure can report them.
    const observation = snapshot();
    const enqueuedAt = waiting ? performance.now() : undefined;
    observation.enqueued = waiting;
    observation.active += Number(!existing && !waiting);
    observation.queue_depth += Number(waiting);
    observation.coalesced = Boolean(existing && !waiting);
    let reported = false;
    function endWait(at: number) {
      if (enqueuedAt !== undefined) {
        observation.wait_ms = Math.round((at - enqueuedAt) * 1_000) / 1_000;
      }
    }
    return new Promise((resolve) => {
      const reader: ArchiveReader = {
        request,
        start: (at, ownsFlight) => {
          endWait(at);
          observation.flight_started = ownsFlight;
          observation.coalesced = !ownsFlight;
        },
        report: (outcome) => {
          if (reported) return;
          reported = true;
          if (!observation.flight_started && !observation.coalesced) endWait(performance.now());
          report(outcome, observation);
        },
        respond: (response) => {
          request.signal.removeEventListener("abort", abort);
          resolve(response);
        },
        release: () => {
          request.signal.removeEventListener("abort", abort);
          if (!flight.readers.delete(reader)) return;
          outstanding -= 1;
          if (flight.timer !== undefined) queued -= 1;
          if (flight.readers.size) return;
          close(flight);
          if (flight.timer !== undefined) {
            clearTimeout(flight.timer);
            delete flight.timer;
            queue.splice(queue.indexOf(flight), 1);
          }
          flight.controller.abort();
        },
      };
      function abort() {
        reader.report("aborted");
        reader.respond(unavailable());
        reader.release();
      }
      flight.readers.add(reader);
      outstanding += 1;
      request.signal.addEventListener("abort", abort, { once: true });
      if (!existing) {
        joinable.set(path, flight);
        queued += 1;
        enqueue(flight);
      } else if (waiting) {
        queued += 1;
      }
    });
  };
}
