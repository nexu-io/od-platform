interface Rejection {
  reason?: string;
  hop?: string;
  hop_class?: string;
  cf_report?: string;
}

export function siteRejectionLogger() {
  const next = new Map<string, number>();
  return (status: 400 | 403, requestId: string, failure: Rejection) => {
    const { reason, hop, hop_class } = failure;
    const key = [status, reason, hop, hop_class].join("/");
    const now = performance.now();
    if (now < (next.get(key) ?? 0)) return;
    next.set(key, now + 60_000);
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
