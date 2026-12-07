import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { motionPaths } from "./motion-api.ts";

type Event = { event: string; properties: Record<string, unknown> };
type ProxyEvent = Event & { event_id: string };
type TracertEvent = Event & { id: string };

const collect = "/a1-tracking-collect";
const handoff = "/auth/upgrade-handoff";
const source = "openmotion_manage_subscription";
const arrivalId = "00000000-0000-4000-8000-000000000001";
const isPageView = ({ event }: Event) => event === "page_view";
const isPricingClick = ({ event, properties }: Event) =>
  event === "ui_click" && properties.element === "open_pricing";

test.skip(
  Boolean(motionSmoke.baseURL) || motionSmoke.image === "od-platform-gateway:compat",
  "Requires the current composed shell build",
);

for (const interaction of ["pointer", "keyboard"] as const) {
  test(`attributes header Pricing from an attributed Explore arrival via ${interaction}`, async ({
    page,
    context,
  }, info) => {
    const signedIn = interaction === "keyboard";
    await context.route("**/__od/registry", async (route) => {
      const response = await route.fetch();
      const registry = await response.json();
      await route.fulfill({
        response,
        json: {
          ...registry,
          defaultLocale: "en",
          links: { ...registry.links, pricing: "https://open-design.ai/pricing/" },
        },
      });
    });
    await context.route("**/__od/campaigns", (route) =>
      route.fulfill({
        json: { schemaVersion: 1, serverTime: new Date().toISOString(), campaigns: [] },
      }),
    );
    await context.route(`**${motionPaths.account}*`, (route) =>
      route.fulfill({
        status: signedIn ? 200 : 401,
        json: {
          authenticated: signedIn,
          authMode: "oidc",
          upgradeHandoffEnabled: true,
          ...(signedIn && { user: { id: "test-user", appUserId: "test-app-user" } }),
        },
      }),
    );
    const proxy: ProxyEvent[] = [];
    const tracert: TracertEvent[] = [];
    await context.route(`**${motionPaths.tracking}`, (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        const { events } = request.postDataJSON() as { events: ProxyEvent[] };
        proxy.push(...events);
        return route.fulfill({ json: { accepted: true } });
      }
      return route.fulfill({
        json: { enabled: true, tracert: { spmA: 10, endpoint: collect, environment: "test" } },
      });
    });
    await context.route(`**${collect}`, (route) => {
      const { batch } = route.request().postDataJSON() as { batch: TracertEvent[] };
      tracert.push(...batch);
      return route.fulfill({
        json: {
          schema_version: 1,
          request_id: "pricing-attribution",
          results: batch.map(({ id }, index) => ({ id, index, status: "accepted" })),
        },
      });
    });
    let proxyClicks: ProxyEvent[] = [];
    let tracertClicks: TracertEvent[] = [];
    await context.route(`**${handoff}?*`, (route) => {
      proxyClicks = proxy.filter(isPricingClick);
      tracertClicks = tracert.filter(isPricingClick);
      return route.fulfill({ contentType: "text/html", body: "<title>Pricing handoff</title>" });
    });

    const suffix = `?utm_source=a1&utm_content=explore%20test&od_entry_source=arrival-test&od_entry_id=${arrivalId}`;
    await page.goto(`/${suffix}`);
    await expect(page).toHaveURL((url) => url.pathname + url.search === `/motion/explore${suffix}`);
    for (const events of [proxy, tracert]) {
      await expect.poll(() => events.find(isPageView)?.properties.page_name).toBe("explore");
    }

    const pricing = page.getByRole("banner").getByRole("link", { name: "Pricing", exact: true });
    await expect(
      page.getByRole("button", { name: signedIn ? "Sign out" : "Sign in" }),
    ).toBeVisible();
    await expect(pricing).toHaveAttribute("href", /^\/auth\/upgrade-handoff\?/u);
    const link = new URL((await pricing.getAttribute("href")) ?? "", page.url());
    expect(link.searchParams.get("expectedAppUserId")).toBe(signedIn ? "test-app-user" : null);
    const [navigation] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === handoff),
      interaction === "pointer" ? pricing.click() : pricing.press("Enter"),
    ]);
    await expect(page).toHaveTitle("Pricing handoff");
    const params = Object.fromEntries(new URL(navigation.url()).searchParams);
    expect(params.od_entry_id).toBe(link.searchParams.get("od_entry_id"));
    expect(params.od_entry_id).not.toBe(arrivalId);
    expect(params).toEqual({
      targetPath: "/pricing",
      ...(signedIn && { requireAuth: "1", expectedAppUserId: "test-app-user" }),
      od_origin: "openmotion",
      od_entry_source: source,
      od_entry_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      od_entry_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
      utm_source: "openmotion",
      utm_medium: "header",
    });
    const expected = {
      page_name: "explore",
      area: "header",
      element: "open_pricing",
      hook_id: "header_pricing",
      interaction_method: interaction,
      entry_id: params.od_entry_id,
    };
    for (const events of [proxyClicks, tracertClicks]) {
      expect(events).toEqual([
        expect.objectContaining({
          event: "ui_click",
          properties: expect.objectContaining(expected),
        }),
      ]);
    }
    expect(proxyClicks[0]?.event_id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(tracertClicks[0]?.id).toBe(proxyClicks[0]?.event_id);
    await info.attach("attribution", {
      contentType: "application/json",
      body: JSON.stringify(
        {
          landing: `/motion/explore${suffix}`,
          handoff,
          params,
          pageViews: [proxy.find(isPageView), tracert.find(isPageView)].map(
            (event) => event?.properties.page_name,
          ),
          proxy: proxyClicks.map(({ properties }) => properties),
          tracert: tracertClicks.map(({ properties }) => properties),
          eventId: proxyClicks[0]?.event_id,
        },
        null,
        2,
      ),
    });
  });
}
