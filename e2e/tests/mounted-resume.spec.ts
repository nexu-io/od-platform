import { storageKey } from "@opendesignai/contracts";
import { storeValues } from "./helpers.ts";
import { expect, test } from "@playwright/test";
import { motionMount } from "../../registry/shell-mount.ts";

const release = {
  version: "a".repeat(64),
  styles: [],
  manifest: {
    specVersion: "1",
    name: "motion",
    title: "Motion",
    version: "1.0.0",
    od: {
      kind: "product",
      capabilities: ["session@1"],
      app: { mount: { expose: "./App", version: "1" } },
    },
  },
};

const editor = `
export function mount(el, ctx) {
  const button = document.createElement("button");
  button.textContent = "Read projects";
  const state = document.createElement("p");
  const stop = ctx.onSessionConfirmed(() => { state.textContent = "Session confirmed · reads resumed"; });
  button.onclick = async () => {
    const response = await fetch("/motion/_svc/motion-api/projects");
    const { status } = response;
    const { state: code } = await response.json();
    state.textContent = "HTTP " + status + " · reads paused";
    await ctx.bridge.invoke("session@1", "reportAuthFailure", { status, code });
  };
  el.innerHTML = '<h1>Motion editor fixture · Project 42</h1><p>Local export · 30 fps</p>';
  el.append(button, state);
  return { unmount() { stop(); el.replaceChildren(); } };
}`;

test("keeps the mounted editor through a 503 and another tab opening appearance", async ({
  page,
  context,
  baseURL,
}, info) => {
  await page.route("**/motion/editor/42", async (route) => {
    const response = await route.fetch();
    const scripts = `<script type="importmap">{"imports":{"@od/motion":"/fixture-motion.js"}}</script>
      <script id="od-motion-release" type="application/json">${JSON.stringify(release)}</script>`;
    await route.fulfill({
      response,
      body: (await response.text()).replace("<head>", "<head>" + scripts),
    });
  });
  await page.route("**/fixture-motion.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: editor }),
  );
  await page.route("**/__od/registry", (route) =>
    route.fulfill({
      json: {
        ...motionMount,
        serviceBase: motionMount.servicePrefix,
        exitOrigin: baseURL,
        products: [{ name: "motion" }],
      },
    }),
  );
  const probe = "**/motion/_shell/session";
  await page.route(probe, (route) => route.fulfill({ json: { state: "matched" } }));
  let user = "alice";
  await page.route("**/motion/_svc/motion-api/account/summary*", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user: { id: user },
        activeWorkspace: { id: "personal", name: "Personal", role: "owner" },
      },
    }),
  );
  await page.route("**/motion/_svc/motion-api/preview/open?*", (route) =>
    route.fulfill({ json: { ok: true, projectId: "42" } }),
  );
  await page.route(
    "**/motion/_svc/motion-api/projects",
    (route) => route.fulfill({ status: 503, json: { state: "unavailable" } }),
    { times: 1 },
  );
  await page.goto("/motion/editor/42");
  const button = page.getByRole("button", { name: "Read projects" });
  await expect(button).toBeVisible();
  const original = await button.elementHandle();
  await page.screenshot({ path: info.outputPath("before.png") });
  await page.evaluate(() => {
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (node instanceof Element && node.matches(".od-route-notice[aria-busy=true]"))
            document.body.dataset.loadingSeen = "true";
        }
      }
    }).observe(document.body, { subtree: true, childList: true });
  });
  const resume = Promise.withResolvers<void>();
  await page.route(
    probe,
    async (route) => {
      await resume.promise;
      await route.fulfill({ status: 503, json: { state: "unavailable" } });
    },
    { times: 1 },
  );
  const recheck = page.waitForRequest(probe);
  const fresh = page.waitForRequest("**/account/summary?refresh=true");
  await button.click();
  await recheck;
  try {
    await expect(page.getByText("HTTP 503 · reads paused")).toBeVisible();
    await page.screenshot({ path: info.outputPath("paused.png") });
  } finally {
    resume.resolve();
  }
  await fresh;
  await expect(page.getByText("Session confirmed · reads resumed")).toBeVisible();
  await page.screenshot({ path: info.outputPath("resumed.png") });
  const settings = await context.newPage();
  await settings.goto("/settings/appearance");
  await expect(settings.locator("#od-settings-theme")).toBeVisible();
  await page.screenshot({ path: info.outputPath("settings-open.png") });
  const hydrate = () =>
    storeValues(settings, "local", {
      "om:account-change": JSON.stringify({ revision: crypto.randomUUID(), signedOut: false }),
    });
  const summary = page.waitForResponse("**/account/summary?refresh=true");
  await hydrate();
  await (await summary).finished();
  await page.bringToFront();
  await expect(page.getByText("Session confirmed · reads resumed")).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await expect(page.locator("body")).not.toHaveAttribute("data-loading-seen", "true");
  user = "bob";
  await hydrate();
  await expect.poll(() => original.evaluate((node) => node.isConnected)).toBe(false);
  await expect(button).toBeVisible();
  const replacement = await button.elementHandle();
  await settings.close();
  const releaseProbe = Promise.withResolvers<void>();
  await page.route(probe, async (route) => {
    await releaseProbe.promise;
    await route.fulfill({ status: 503, json: { state: "unavailable" } });
  });
  await storeValues(page, "local", {
    [storageKey("shell", "auth.logout-sync")]: "42",
    [storageKey("shell", "auth.sync")]: JSON.stringify({
      type: "login",
      at: 43,
      revision: "next",
      logoutStamp: "42",
    }),
    "om:account-change": JSON.stringify({ revision: "next", signedOut: false }),
  });
  try {
    await page.locator("body").dispatchEvent("visibilitychange", { bubbles: true });
    expect(await replacement.evaluate((node) => node.isConnected)).toBe(false);
    await page.screenshot({ path: info.outputPath("missed-logout.png") });
  } finally {
    releaseProbe.resolve();
  }
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(button).toHaveCount(0);
});
