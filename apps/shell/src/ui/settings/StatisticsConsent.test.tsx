// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  STATISTICS_CONSENT_ORIGIN,
  type StatisticsConsentStatus,
} from "../../../../../registry/statistics-consent.ts";
import { PrivacySettings } from "./Preferences.tsx";

const mocks = vi.hoisted(() => ({
  read: vi.fn<(signal: AbortSignal) => Promise<StatisticsConsentStatus | null>>(),
  write: vi.fn<(granted: boolean, revision: string, signal: AbortSignal) => Promise<void>>(),
  setConsent: vi.fn<(granted: boolean) => void>(),
  session: { account: { state: "signed-out" }, loading: false, busy: false },
}));

vi.mock("../../tracking/statistics-consent.ts", () => ({
  statisticsConsentApi: () => ({ read: mocks.read, write: mocks.write }),
}));
vi.mock("../context.ts", async () => ({
  ThemeContext: (await import("react")).createContext(null),
  useShell: () => ({
    tracking: {
      setConsent: mocks.setConsent,
      subscribeConsent: () => () => {},
      consent: () => true,
    },
    session: { subscribe: () => () => {}, snapshot: () => mocks.session },
  }),
  useShellLanguage: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  vi.resetAllMocks();
  mocks.session.loading = false;
  mocks.session.busy = false;
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", { origin: STATISTICS_CONSENT_ORIGIN });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<PrivacySettings />));
  const input = (index = 1) => container.querySelectorAll<HTMLInputElement>("input")[index]!;
  return {
    container,
    input,
    click: (index = 1) => act(async () => input(index).click()),
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("renders unchecked despite the legacy default and confirms explicit grant and withdrawal", async () => {
  mocks.read
    .mockResolvedValueOnce({ granted: false, blocked: false, revision: "initial" })
    .mockResolvedValueOnce({ granted: true, blocked: false, revision: "next" })
    .mockResolvedValueOnce({ granted: false, blocked: false, revision: "revoked" });
  mocks.write.mockResolvedValue(undefined);
  const view = await mount();
  try {
    expect(view.input(0).checked).toBe(true);
    expect(view.input().checked).toBe(false);
    expect(mocks.write).not.toHaveBeenCalled();
    await view.click();
    expect(mocks.write).toHaveBeenCalledWith(true, "initial", expect.any(AbortSignal));
    expect(mocks.setConsent).not.toHaveBeenCalled();
    expect(view.input().checked).toBe(true);
    await view.click();
    expect(mocks.write).toHaveBeenLastCalledWith(false, "next", expect.any(AbortSignal));
    expect(mocks.setConsent).not.toHaveBeenCalled();
    expect(view.input().checked).toBe(false);
  } finally {
    await view.cleanup();
  }
});

it("keeps local tracking unchanged if a competing choice prevents confirmation", async () => {
  mocks.read
    .mockResolvedValueOnce({ granted: false, blocked: false, revision: "initial" })
    .mockResolvedValueOnce({ granted: false, blocked: false, revision: "revoked" });
  mocks.write.mockResolvedValue(undefined);
  const view = await mount();
  try {
    await view.click();
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(mocks.setConsent).not.toHaveBeenCalled();
    expect(view.input().disabled).toBe(true);
  } finally {
    await view.cleanup();
  }
});

it("retains legacy settings when the authority is not enabled", async () => {
  mocks.read.mockResolvedValue(null);
  const view = await mount();
  try {
    expect(view.input(0).checked).toBe(true);
    expect(view.container.querySelectorAll("input")).toHaveLength(1);
    expect(mocks.write).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});

it("keeps local tracking opt-out available without granting release consent", async () => {
  mocks.read.mockResolvedValue({ granted: false, blocked: false, revision: "initial" });
  const view = await mount();
  try {
    expect(view.input(0).checked).toBe(true);
    expect(view.input().checked).toBe(false);
    await view.click(0);
    expect(mocks.setConsent).toHaveBeenCalledWith(false);
    expect(mocks.write).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});

it("retains the local tracking control when the authority cannot be read", async () => {
  mocks.read.mockRejectedValue(new Error("unavailable"));
  const view = await mount();
  try {
    expect(view.input(0).disabled).toBe(false);
    expect(view.input().disabled).toBe(true);
    await view.click(0);
    expect(mocks.setConsent).toHaveBeenCalledWith(false);
    expect(mocks.write).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});

it("keeps local opt-out available while the account identity is loading", async () => {
  mocks.session.loading = true;
  const view = await mount();
  try {
    expect(view.container.querySelectorAll("input")).toHaveLength(1);
    await view.click(0);
    expect(mocks.setConsent).toHaveBeenCalledWith(false);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});
