import { isDeepStrictEqual } from "node:util";

const refreshMs = 2_000;
const leaseMs = 5_000;

type Snapshot<T> = { status: "ready" | "stale"; value: T } | { status: "missing" | "unavailable" };

export function leasedSnapshot<S, T>(
  read: () => Promise<S | undefined>,
  generation: (source: S) => number,
  validate: (source: S) => T | Promise<T>,
  options: {
    name: string;
    clock?: () => number;
    retainOnReadFailure?: boolean;
    continuous?: boolean;
    loadTimeoutMs?: number;
  },
) {
  const clock = options.clock ?? (() => performance.now());
  let observed: { generation: number; source: S } | undefined;
  let safe: { value: T; readAt: number } | undefined;
  let missing = false;
  let initialized = false;
  let lastAccess = -Infinity;
  let nextRefresh = -Infinity;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  let replacing = false;
  let blocking: Promise<void> | undefined;

  function readFailure(reason: string) {
    missing = false;
    if (!options.retainOnReadFailure) safe = undefined;
    console.warn(`od-platform gateway: ${options.name} ${reason}`);
  }

  function peek(): Snapshot<T> {
    if (!safe) return { status: missing ? "missing" : "unavailable" };
    return { status: clock() < safe.readAt + leaseMs ? "ready" : "stale", value: safe.value };
  }

  async function refresh() {
    const readAt = clock();
    let active = true;
    let deadline: NodeJS.Timeout | undefined;
    const current = () => active && clock() < readAt + leaseMs;
    async function load() {
      let source: S | undefined;
      try {
        source = await read();
      } catch {
        if (current()) readFailure("read failed");
        return;
      }
      if (!current()) return;
      if (source === undefined) {
        safe = undefined;
        missing = true;
        return;
      }
      missing = false;
      const revision = generation(source);
      if (
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        (observed &&
          (revision < observed.generation ||
            (revision === observed.generation && !isDeepStrictEqual(source, observed.source))))
      ) {
        readFailure("generation regression or conflict rejected");
        return;
      }
      if (observed?.generation !== revision) {
        safe = undefined;
        replacing = observed !== undefined;
      }
      observed = { generation: revision, source: structuredClone(source) };
      try {
        const value = await validate(observed.source);
        if (current()) safe = { value, readAt };
      } catch {
        if (!current()) return;
        // A confirmed revision with invalid contents must not resurrect an earlier allow.
        safe = undefined;
        console.warn(`od-platform gateway: ${options.name} validation failed`);
      }
    }
    try {
      await Promise.race([
        load().catch(() => {
          if (current()) readFailure("refresh failed");
        }),
        new Promise<void>((resolve) => {
          deadline = setTimeout(() => {
            active = false;
            readFailure("refresh timed out");
            resolve();
          }, options.loadTimeoutMs ?? leaseMs).unref();
        }),
      ]);
    } finally {
      active = false;
      clearTimeout(deadline);
    }
  }

  function start() {
    if (inFlight) return inFlight;
    clearTimeout(timer);
    inFlight = refresh().finally(() => {
      initialized = true;
      inFlight = undefined;
      replacing = false;
      nextRefresh = clock() + refreshMs;
      timer = setTimeout(() => {
        if (options.continuous || clock() < lastAccess + leaseMs) void start();
      }, refreshMs).unref();
    });
    return inFlight;
  }

  if (options.continuous) void start();

  return {
    async get() {
      const now = clock();
      const idle = now >= lastAccess + leaseMs;
      lastAccess = now;
      if (!blocking && (!initialized || (idle && now >= nextRefresh)))
        blocking = start().finally(() => {
          blocking = undefined;
        });
      if (blocking) await blocking;
      else if (now >= nextRefresh) void start();
      return peek();
    },
    peek,
    pendingReplacement: () => (replacing ? inFlight : undefined),
  };
}
