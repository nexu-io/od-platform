interface Limits {
  concurrencyLimit: number;
  queueLimit: number;
  queueTimeoutMs: number;
}

export type ArchiveFailure = "saturated" | "queue_timeout" | "aborted";

export interface ArchiveReader {
  request: Request;
  respond: (response: Response) => void;
  release: () => void;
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
  unavailable: (outcome: ArchiveFailure) => Response,
) {
  const joinable = new Map<string, ArchiveFlight>();
  const queue: ArchiveFlight[] = [];
  let active = 0;
  let outstanding = 0;
  let queued = 0;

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
        reader.respond(unavailable("queue_timeout"));
        reader.release();
      }
    }, limits.queueTimeoutMs);
    queue.push(flight);
    drain();
  }

  return (request: Request, path: string): Promise<Response> => {
    if (request.signal.aborted) return Promise.resolve(unavailable("aborted"));
    if (outstanding >= limits.concurrencyLimit + limits.queueLimit) {
      return Promise.resolve(unavailable("saturated"));
    }
    const existing = joinable.get(path);
    const waiting = existing ? existing.timer !== undefined : active >= limits.concurrencyLimit;
    if (waiting && queued >= limits.queueLimit) {
      return Promise.resolve(unavailable("saturated"));
    }
    const flight: ArchiveFlight = existing ?? {
      path,
      readers: new Set(),
      controller: new AbortController(),
    };
    return new Promise((resolve) => {
      const reader: ArchiveReader = {
        request,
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
        reader.respond(unavailable("aborted"));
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
