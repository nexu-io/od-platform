import { isPlainObject, type BillingSummary } from "@opendesignai/contracts";

export function billingStatus(configured: boolean) {
  return configured
    ? {}
    : ({ status: "degraded", reason: "The billing service is not configured" } as const);
}

export function billingSummary(raw: unknown): BillingSummary {
  if (!isPlainObject(raw) || raw.unavailable === true) return { available: false };
  const plan = typeof raw.plan === "string" ? raw.plan.trim().toLowerCase() : "";
  if (!plan) return { available: false };
  const { balanceUsd, mediaEntitlement, quota } = raw;
  const summary: BillingSummary = {
    available: true,
    plan,
    ...(typeof balanceUsd === "string" || balanceUsd === null ? { balance: balanceUsd } : {}),
    ...(mediaEntitlement === "included" ||
    mediaEntitlement === "not-included" ||
    mediaEntitlement === "unknown"
      ? { mediaEntitlement }
      : {}),
  };
  if (isPlainObject(quota)) {
    const { kind, remainingPercent, resetsAt } = quota;
    if (
      (kind === "5h" || kind === "7d") &&
      typeof remainingPercent === "number" &&
      Number.isFinite(remainingPercent) &&
      (typeof resetsAt === "string" || resetsAt === null)
    ) {
      summary.quota = { window: kind, remainingPercent, resetsAt };
    }
  }
  return summary;
}
