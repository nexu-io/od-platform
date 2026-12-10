import { expect } from "@playwright/test";
import { test, type Drill } from "./traffic-drill-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

async function checkSummary(
  drill: Drill,
  requests: number,
  entities: number | null,
  accounts: number | null,
  covered: number,
  authUnknown: number,
) {
  const summary = await drill.summary();
  await test.info().attach("fixture aggregates", {
    body: JSON.stringify(summary),
    contentType: "application/json",
  });
  expect(summary).toEqual({
    affectedBrowserRequests: requests,
    observedBrowserEntities: entities,
    verifiedBrowserAccounts: accounts,
    coveredBrowserRequests: covered,
    coverage: requests ? covered / requests : null,
    unknownAuthRequests: authUnknown,
  });
}

test("fixture: counts independent consenting browsers as separate observed entities", async ({
  drill,
}) => {
  for (let index = 0; index < 4; index += 1) {
    const page = await drill.browser();
    await drill.consent(page, { visitor: true, account: false });
    expect(await drill.fault(page)).toBe(404);
  }
  await checkSummary(drill, 4, 4, null, 4, 4);
});

test("fixture: deduplicates one verified account across consenting devices", async ({ drill }) => {
  for (let device = 0; device < 2; device += 1) {
    const page = await drill.browser();
    await drill.login(page, "synthetic-a");
    await drill.consent(page);
    expect(await drill.fault(page)).toBe(404);
  }
  await checkSummary(drill, 2, 1, 1, 2, 0);
});

test("fixture: refresh and another tab do not mint additional visitors", async ({ drill }) => {
  const page = await drill.browser();
  await drill.consent(page);
  const tab = await drill.tab(page);
  expect(await drill.fault(page)).toBe(404);
  expect((await page.reload())?.status()).toBe(404);
  expect(await drill.fault(tab)).toBe(404);
  expect((await tab.reload())?.status()).toBe(404);
  await checkSummary(drill, 4, 1, null, 4, 4);
});

test("fixture: links anonymous and verified events only in the same authorized session", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await drill.login(page, "synthetic-a");
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 2, 1, 1, 2, 1);
  expect(await drill.visitorRotated(page, () => drill.logout(page))).toBe(true);
  await checkSummary(drill, 2, 1, 1, 2, 1);
});

test("fixture: account consent cannot backfill earlier visitor-only events", async ({ drill }) => {
  const page = await drill.browser();
  await drill.consent(page, { visitor: true, account: false });
  expect(await drill.fault(page)).toBe(404);
  await drill.consent(page);
  await drill.login(page, "synthetic-a");
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 2, 2, 1, 2, 1);
});

test("fixture: logged-in visitor-only consent and account-only withdrawal disable association", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.login(page, "synthetic-a");
  const visitorOnly = { visitor: true, account: false };
  await drill.consent(page, visitorOnly);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, null, 1, 1);
  drill.resetWindow();
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, 1, 1, 0);
  drill.resetWindow();
  expect(await drill.visitorRotated(page, () => drill.consent(page, visitorOnly))).toBe(true);
  expect(await drill.hasVisitor(page)).toBe(true);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, null, 1, 1);
});

test("fixture: logout requires fresh association consent before the next account", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.login(page, "synthetic-a");
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  expect(await drill.visitorRotated(page, () => drill.logout(page))).toBe(true);
  expect(await drill.fault(page)).toBe(404);
  await drill.login(page, "synthetic-b");
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 3, 2, 1, 3, 2);
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 4, 3, 2, 4, 2);
});

test("fixture: direct account switch rotates visitor and resets association consent", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.login(page, "synthetic-a");
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  expect(await drill.visitorRotated(page, () => drill.login(page, "synthetic-b"))).toBe(true);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 2, 2, 1, 2, 1);
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 3, 3, 2, 3, 1);
  drill.resetWindow();
  await page.context().clearCookies();
  await drill.login(page, "synthetic-a");
  expect(await drill.hasVisitor(page)).toBe(false);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, null, null, 0, 1);
});

test("fixture: empty window and cleared cookie cannot revive a visitor automatically", async ({
  drill,
}) => {
  const page = await drill.browser();
  await checkSummary(drill, 0, null, null, 0, 0);
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await page.context().clearCookies();
  await drill.logout(page);
  expect(await drill.fault(page)).toBe(404);
  expect(await drill.hasVisitor(page)).toBe(false);
  await checkSummary(drill, 2, 1, null, 1, 2);
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 3, 2, null, 2, 3);
});

test("fixture: refusal and withdrawal make new requests unknown without issuing a visitor", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.login(page, "synthetic-a");
  expect(await drill.hasVisitor(page)).toBe(false);
  expect(await drill.fault(page)).toBe(404);
  await drill.consent(page, { visitor: false, account: false });
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 2, null, null, 0, 2);
  await drill.consent(page, { visitor: false, account: true });
  expect(await drill.hasVisitor(page)).toBe(false);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 3, null, null, 0, 3);
  drill.resetWindow();
  await drill.consent(page);
  expect(await drill.hasVisitor(page)).toBe(true);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, 1, 1, 0);
  drill.resetWindow();
  await drill.consent(page, { visitor: false, account: false });
  expect(await drill.hasVisitor(page)).toBe(false);
  expect(await drill.fault(page)).toBe(404);
  const tab = await drill.tab(page);
  expect(await drill.fault(tab)).toBe(404);
  expect(await drill.hasVisitor(page)).toBe(false);
  await checkSummary(drill, 2, null, null, 0, 2);
});

test("fixture: identity service unavailability preserves original response and unknown auth", async ({
  drill,
}) => {
  const page = await drill.browser();
  await drill.login(page, "synthetic-a");
  await drill.consent(page);
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, 1, 1, 0);
  await drill.identityUnavailable();
  drill.resetWindow();
  expect(await drill.fault(page)).toBe(404);
  await checkSummary(drill, 1, 1, null, 1, 1);
});
