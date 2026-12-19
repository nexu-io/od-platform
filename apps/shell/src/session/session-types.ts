import type {
  AuthFailureOutcome,
  BillingSummary,
  SessionAccount,
  TrackEvent,
} from "@opendesignai/contracts";
import type { MotionMount } from "../../../../registry/shell-mount.ts";
import type { StudioApp } from "../../../../registry/studio.ts";
import type { DesktopHost } from "../desktop/host.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import type { createPersistence } from "../storage/persistence.ts";
import type { createTracking } from "../tracking/tracking.ts";
import type { AccountSummary } from "./api.ts";
import type { PairState } from "./mounted-session.ts";
import type { LoginChange } from "./startup-session.ts";
import type { PricingAttribution } from "./pricing.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];

export type SessionOptions = {
  studio?: StudioApp | undefined;
  studioLegacyTest?: true | undefined;
  ogsdGame?: boolean | undefined;
  mount?: MotionMount | undefined;
  desktop?: DesktopHost | undefined;
  onVisible?(): void;
  onRevalidated?(): void;
  product: string | undefined;
  auth: string | undefined;
  pricing: string | undefined;
  locale: string;
  storage: Storage;
  tracking: ReturnType<typeof createTracking>;
  trackingProduct(): string;
  pricingAttribution?(at: Date): PricingAttribution | undefined;
  track(event: TrackEvent, signal?: AbortSignal): Promise<unknown>;
  history?: HistoryCoordinator;
  href(): string;
  accountChanged(account: SessionAccount): void;
  billingChanged?(billing: BillingSummary): void;
};

export type SessionSummary = AccountSummary & {
  checked?: SessionAccount;
  pair?: PairState | undefined;
  generation?: string | undefined;
};

export type ReadSummary = (
  force: boolean,
  signal: AbortSignal,
  confirmed?: (change: LoginChange) => void,
) => Promise<SessionSummary>;

export type SessionView = AccountSummary & {
  guestLogin?: boolean;
  pair?: PairState | undefined;
  loading: boolean;
  busy: boolean;
  message: string;
  hasDraft: boolean;
};

export type SessionRead = {
  controller: AbortController;
  promise: Promise<SessionAccount>;
  forced: boolean;
  initialSilent?: { generation: string | undefined };
  recovery?: Promise<AuthFailureOutcome>;
};
