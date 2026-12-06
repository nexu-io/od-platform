// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createPersistence } from "../storage/persistence.ts";
import { createCampaignFatigue } from "./fatigue.ts";

afterEach(() => vi.restoreAllMocks());

const refuse = () => {
  throw new Error("blocked");
};

function blockedFatigue() {
  vi.spyOn(document, "cookie", "get").mockImplementation(refuse);
  vi.spyOn(document, "cookie", "set").mockImplementation(refuse);
  return createCampaignFatigue(createPersistence({ open: refuse }).shell);
}

it("shows a banner whose stored dismissal cannot be read until it is dismissed on this page", () => {
  const fatigue = blockedFatigue();
  const now = new Date(2026, 11, 5, 9);
  expect(fatigue.bannerDismissed("winter", now)).toBe(false);
  fatigue.dismissBanner("winter", now);
  expect(fatigue.bannerDismissed("winter", now)).toBe(true);
});

it("treats a modal as unseen without readable storage or cookies until it is seen on this page", () => {
  const fatigue = blockedFatigue();
  expect(fatigue.modalSeen("winter")).toBe(false);
  fatigue.markSeen("winter");
  expect(fatigue.modalSeen("winter")).toBe(true);
});
