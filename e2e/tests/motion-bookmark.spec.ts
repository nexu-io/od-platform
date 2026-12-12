import { expect, test } from "@playwright/test";
import { GAME_FIXTURE_MODULE } from "../../registry/game-fixture.ts";
import { checkMotionBookmark } from "../rehearsal/motion-bookmark.ts";

const digest = "sha256:" + "1".repeat(64);
const shorts = "/studios/shorts?t=1&t=2&next=%2F";

for (const [fault, stage] of [
  ["pass", ""],
  ["preflight", "document-preflight"],
  ["interruption", "navigation-commit"],
  ["status", "navigation-commit"],
  ["redirect", "canonical-url"],
  ["frame", "visible-frame"],
  ["header", "document-digest"],
  ["meta", "document-digest"],
  ["fixture", "fixture-isolation"],
  ["fixture-request", "fixture-isolation"],
] as const) {
  test(`Motion bookmark rehearsal identifies the first failure (${fault})`, async ({
    page,
    baseURL,
  }) => {
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).pathname === GAME_FIXTURE_MODULE) {
        return route.fulfill({ contentType: "text/javascript", body: "" });
      }
      if (fault === "interruption") {
        await page.goto("about:blank");
        return route.abort();
      }
      const target = fault === "redirect" ? "/unexpected" : "/motion" + shorts + "#bookmark";
      const frame = fault === "frame" ? "" : '<div class="od-frame">Shell</div>';
      const release = fault === "meta" ? "unexpected" : digest;
      const fixture =
        fault === "fixture-request"
          ? `<script src="${GAME_FIXTURE_MODULE}"></script>`
          : fault === "pass"
            ? ""
            : '<div data-testid="game-test-fixture"></div>';
      await route.fulfill({
        status: fault === "status" ? 503 : 200,
        contentType: "text/html",
        headers: { "x-od-release": fault === "header" ? "unexpected" : digest },
        body: `<meta name="od-release" content="${release}">${frame}${fixture}
          <script>history.replaceState(null, "", ${JSON.stringify(target)})</script>`,
      });
    });
    try {
      const result = checkMotionBookmark(page, baseURL!, "shorts", digest, async (path) => {
        expect(path).toBe(shorts);
        if (fault === "preflight") throw new Error("synthetic preflight failure");
      });
      if (!stage) await result;
      else
        await expect(result).rejects.toThrow(
          new Error(`Motion bookmark shorts failed at ${stage}`),
        );
    } finally {
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
