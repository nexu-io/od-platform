import type { BillingSummary, SessionAccount, TrackEvent } from "@opendesignai/contracts";
import type { MotionMount } from "../../../../registry/shell-mount.ts";
import type { DesktopHost } from "../desktop/host.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import type { ShellStorage } from "../storage/preference.ts";
import type { createTracking } from "../tracking/tracking.ts";
import type { PricingAttribution } from "./pricing.ts";

export type SessionOptions = {
  ogsdGame?: boolean | undefined;
  mount?: MotionMount | undefined;
  desktop?: DesktopHost | undefined;
  onVisible?(): void;
  onRevalidated?(): void;
  product: string | undefined;
  auth: string | undefined;
  pricing: string | undefined;
  locale: string;
  storage: ShellStorage;
  tracking: ReturnType<typeof createTracking>;
  trackingProduct(): string;
  pricingAttribution?(at: Date): PricingAttribution | undefined;
  track(event: TrackEvent, signal?: AbortSignal): Promise<unknown>;
  history?: HistoryCoordinator;
  href(): string;
  accountChanged(account: SessionAccount): void;
  billingChanged?(billing: BillingSummary): void;
};
