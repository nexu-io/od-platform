import type { Writable } from "node:stream";

const reserveBytes = 64 * 1024;

export function createCompletionLog(output: Writable, summarize: boolean) {
  const priorityQueue: Buffer[] = [];
  let queuedBytes = 0;
  let blocked = false;
  const dropped = { regular: 0, priority: 0 };
  const cycle = { regular: 0, priority: 0 };

  function drop(priority: boolean, count = 1) {
    const kind = priority ? "priority" : "regular";
    dropped[kind] += count;
    cycle[kind] += count;
  }

  function send(line: string | Buffer) {
    // A false return means this line was accepted. Only subsequent lines need buffering.
    if (!output.write(line)) {
      blocked = true;
      output.once("drain", resume);
    }
  }

  function resume() {
    blocked = false;
    while (priorityQueue.length) {
      const line = priorityQueue.shift()!;
      queuedBytes -= line.length;
      send(line);
      if (blocked) return;
    }
    if (summarize && (cycle.regular || cycle.priority)) {
      const summary = JSON.stringify({
        event: "completion_logs_dropped",
        timestamp: new Date().toISOString(),
        ...cycle,
      });
      cycle.regular = cycle.priority = 0;
      send(summary + "\n");
    }
  }

  output.once("error", () => {
    output.off("drain", resume);
    drop(true, priorityQueue.length);
    priorityQueue.length = queuedBytes = 0;
  });

  return {
    write(line: string, priority: boolean) {
      if (output.destroyed) return drop(priority);
      if (!blocked) return send(line + "\n");
      if (!priority || queuedBytes + Buffer.byteLength(line) + 1 > reserveBytes)
        return drop(priority);
      const buffer = Buffer.from(line + "\n");
      queuedBytes += buffer.length;
      priorityQueue.push(buffer);
    },
    stats() {
      return {
        queuedBytes: queuedBytes + output.writableLength,
        ...dropped,
      };
    },
  };
}
