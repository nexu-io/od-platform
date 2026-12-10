export function statusBucket(status: number | null): string {
  if (status === null) return "no_response";
  if ([400, 401, 403, 404, 429, 500, 502, 503, 504].includes(status)) return String(status);
  if (status >= 400 && status < 500) return "other4xx";
  if (status >= 500 && status < 600) return "other5xx";
  if (status >= 100 && status < 400) return `${Math.trunc(status / 100)}xx`;
  return "other";
}
