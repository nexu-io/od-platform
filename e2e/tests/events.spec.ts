import { expect, test } from "@playwright/test";
import { consoleLog, expectCleanUnmounts, liveMounts, shellNav } from "./helpers.ts";

test("two live product bridges exchange events and reject a foreign publication", async ({
  page,
}) => {
  const log = consoleLog(page);
  await page.goto("/alpha/explore?eventPeer");
  await expect.poll(() => log.includes("[alpha] mounted")).toBe(true);
  await page.getByTestId("alpha-event-peer").click();
  await expect(page).toHaveURL(/\/beta\?eventPeer/);
  await expect
    .poll(() => log)
    .toEqual(
      expect.arrayContaining([
        '[alpha] received ping {"id":"round-trip"}',
        '[beta] received pong {"id":"round-trip"}',
        "[beta] publication denied POLICY_DENIED",
      ]),
    );
  expect(log).not.toContain('[beta] received pong "forged"');
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 0, beta: 1 });
  await expectCleanUnmounts(page);
  await expect(shellNav(page)).toBeVisible();
});
