import { expect, test } from "@playwright/test";
import { checkMotionBookmark } from "../rehearsal/motion-bookmark.ts";

const digest = "sha256:" + "1".repeat(64);
const shorts = "/studios/shorts?t=1&t=2&next=%2F";
const checkDocument = async (path: string) => expect(path).toBe(shorts);

for (const stage of [
  "pass",
  "navigation-commit",
  "canonical-url",
  "visible-frame",
  "document-digest",
  "fixture-isolation",
]) {
  test(`Motion bookmark rehearsal reports only the first failing stage (${stage})`, async ({
    page,
    baseURL,
  }) => {
    await page.route("**/*", async (route) => {
      if (stage === "navigation-commit") {
        await page.goto("about:blank");
        return route.abort();
      }
      const target = stage === "canonical-url" ? "/unexpected" : "/motion" + shorts + "#bookmark";
      const frame = stage === "visible-frame" ? "" : '<div class="od-frame">Shell</div>';
      const release = stage === "document-digest" ? "unexpected" : digest;
      const fixture = stage === "pass" ? "" : '<div data-testid="game-test-fixture"></div>';
      await route.fulfill({
        contentType: "text/html",
        headers: { "x-od-release": digest },
        body: `<meta name="od-release" content="${release}">${frame}${fixture}
          <script>history.replaceState(null, "", ${JSON.stringify(target)})</script>`,
      });
    });
    const result = checkMotionBookmark(page, baseURL!, "shorts", digest, checkDocument);
    if (stage === "pass") await result;
    else
      await expect(result).rejects.toThrow(new Error(`Motion bookmark shorts failed at ${stage}`));
  });
}
