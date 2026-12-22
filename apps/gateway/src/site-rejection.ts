interface Rejection {
  reason?: string;
  hop?: string;
  hop_class?: string;
  cf_report?: string;
}

const windowMs = 60_000;

export function siteRejectionLogger() {
  const counts = new Map<
    string,
    {
      status: number;
      reason: string | undefined;
      hop: string | undefined;
      classes: Set<string | undefined>;
      total: number;
    }
  >();
  let timer: NodeJS.Timeout | undefined;
  let deadline = 0;

  function summarize() {
    clearTimeout(timer);
    timer = undefined;
    for (const { status, reason, hop, classes, total } of counts.values()) {
      console.warn(
        JSON.stringify({
          event: "site_rejection_summary",
          status,
          reason,
          hop,
          window_ms: windowMs,
          total,
          suppressed: total - classes.size,
        }),
      );
    }
    counts.clear();
  }

  return (status: 400 | 403, requestId: string, failure: Rejection) => {
    const now = performance.now();
    if (timer && now >= deadline) summarize();
    if (!timer) {
      deadline = now + windowMs;
      timer = setTimeout(summarize, windowMs).unref();
    }
    const { reason, hop, hop_class } = failure;
    const key = [status, reason, hop].join("/");
    let count = counts.get(key);
    if (!count) {
      count = { status, reason, hop, classes: new Set(), total: 0 };
      counts.set(key, count);
    }
    count.total++;
    if (count.classes.has(hop_class)) return;
    count.classes.add(hop_class);
    console.warn(
      JSON.stringify({
        event: "site_request_rejected",
        status,
        reason,
        hop,
        hop_class,
        cf_report: failure.cf_report,
        request_id: requestId,
      }),
    );
  };
}
