import { studioGame, studioMotion, studioLinks } from "../../../../registry/studio.ts";
import { bindGameDocument } from "../session/ogsd.ts";
import { productionOrigin } from "../../../../registry/production-site.ts";
import { shellFetch } from "@opendesignai/shell-sdk";
import { ogsdApi, ogsdBase, ogsdDual, ogsdOrigin } from "../../../../registry/ogsd-game.ts";
import campaignFile from "../../../../registry/campaigns.json" with { type: "json" };
import type { SessionAccount, TrackEvent } from "@opendesignai/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { createSession } from "../session/session.ts";
import { createPersistence } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { createBilling } from "./billing.ts";
import { createCampaignAttribution } from "./campaigns.ts";

const shellOrigin = "https://shell.invalid";
const pricingOrigin = "https://pay.invalid";
const handoff = "/auth/upgrade-handoff";
const entryId = "7d1c6f4e-6a1f-4c55-9a43-0c7a4a0a8f11";
const targetPath = (href: string | undefined) =>
  new URL(href!, shellOrigin).searchParams.get("targetPath");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture({
  state = "signed-in",
  frame = false,
  mountedGame = false,
  desktop = false,
  campaigns = createCampaignAttribution(),
  pricing = pricingOrigin + "/pricing/",
}: {
  state?: SessionAccount["state"];
  frame?: boolean;
  mountedGame?: boolean;
  desktop?: boolean;
  campaigns?: ReturnType<typeof createCampaignAttribution>;
  pricing?: string;
} = {}) {
  const assign = vi.fn<(href: string) => void>();
  const link = { href: "", rel: "", click: vi.fn<() => void>() };
  const popup = {
    closed: false,
    close: vi.fn<() => void>(),
    opener: {} as object | null,
    document: { createElement: () => link, body: { append() {} } },
  };
  const open = vi.fn<(href: string, target: string) => typeof popup | null>(() => popup);
  const browser = Object.assign(new EventTarget(), {
    open,
    parent: {} as object,
  });
  if (!frame) browser.parent = browser;
  vi.stubGlobal("window", browser);
  vi.stubGlobal("location", { origin: shellOrigin, pathname: "/sample/start", assign });
  const values = new Map<string, string>();
  const storage = createPersistence({
    open: () => ({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    }),
  }).shell;
  const session = createSession({
    product: mountedGame ? ogsdApi : undefined,
    ogsdGame: mountedGame,
    auth: "/auth",
    pricing,
    locale: "zh-CN",
    storage,
    tracking: createTracking(undefined, storage),
    trackingProduct: () => "home-name",
    track: async () => {},
    href: () => "/sample/start",
    accountChanged() {},
  });
  const view = {
    ...session.snapshot(),
    account: {
      state,
      user: { id: "one" },
      workspace: { id: "A", name: "Workspace A", role: "owner" as const },
    },
    billing: { available: true, plan: "plus" },
    appUserId: "fixture-user",
  };
  if (!mountedGame) {
    vi.spyOn(session, "snapshot").mockReturnValue(view);
    vi.spyOn(session, "getAccount").mockImplementation(async () => view.account);
  }
  const track = vi.fn<(product: string, event: TrackEvent) => void>();
  const options: Parameters<typeof createBilling>[0] = {
    desktop: desktop
      ? {
          hasMethod: () => false,
          invoke: async () => undefined,
          subscribe: () => undefined,
        }
      : undefined,
    service: undefined,
    links: { pricing, billingConsole: "https://console.invalid/dashboard" },
    locale: "zh-CN",
    session,
    campaigns,
    storage,
    homeProduct: () => ({ name: "sample", trackingProduct: "home-name" }),
    track,
    catalogChanged: vi.fn<() => void>(),
    summaryChanged: vi.fn<Parameters<typeof createBilling>[0]["summaryChanged"]>(),
  };
  return {
    billing: createBilling(options),
    browser,
    options,
    assign,
    open,
    popup,
    link,
    track,
    campaigns,
    view,
    url: () => new URL(assign.mock.lastCall![0], shellOrigin),
  };
}

it("updates the header handoff locale and retains the prior plan for checkout return", () => {
  const { billing, options } = fixture();
  const product = options.homeProduct();
  expect(targetPath(billing.headerPricingLink(product, entryId)?.href)).toBe("/zh/pricing");

  options.locale = "en";
  const link = billing.headerPricingLink(product, entryId)!;
  expect(targetPath(link.href)).toBe("/pricing");
  const { event, remember } = link.click("explore", "keyboard");
  expect(event).toEqual({
    event: "ui_click",
    properties: {
      page_name: "explore",
      area: "header",
      element: "open_pricing",
      hook_id: "header_pricing",
      entry_id: entryId,
      interaction_method: "keyboard",
    },
  });
  expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
  remember();
  expect(JSON.parse(options.storage.get("billing.pending-checkout", "session")!)).toMatchObject({
    fields: { entry_id: entryId, user_plan: "plus" },
  });
});

it.each([
  ["case", "https://PAY.INVALID/pricing/", true],
  ["standard port", "https://pay.invalid:443/pricing/", true],
  ["other port", "https://pay.invalid:9443/pricing/", false],
  ["userinfo", "https://fixture@pay.invalid/pricing/", false],
  ["child", "https://child.pay.invalid/pricing/", false],
  ["sibling", "https://pay.invalid.example/pricing/", false],
])("checks the billing origin with %s", async (_case, url, ok) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  const { billing, assign, track } = fixture();
  const result = await billing.openCheckout({ url });
  expect(result).toMatchObject(
    ok ? { ok: true, data: { opened: true } } : { ok: false, error: { code: "POLICY_DENIED" } },
  );
  expect(assign).toHaveBeenCalledTimes(ok ? 1 : 0);
  expect(track).toHaveBeenCalledTimes(ok ? 1 : 0);
});

it.each([
  { state: "signed-out", frame: false, desktop: false },
  { state: "signed-in", frame: true, desktop: false },
  { state: "signed-in", frame: false, desktop: true },
] as const)(
  "opens pricing with session $state, frame $frame and desktop $desktop",
  async (mode) => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const { billing, assign, open, popup, link } = fixture(mode);
    expect(await billing.openCheckout({})).toEqual({ ok: true, data: { opened: true } });
    const detached = mode.frame || mode.desktop;
    expect(open.mock.calls).toEqual(detached ? [["about:blank", "_blank"]] : []);
    expect(assign).toHaveBeenCalledTimes(detached ? 0 : 1);
    expect(link.click).toHaveBeenCalledTimes(detached ? 1 : 0);
    expect(popup.opener === null).toBe(detached);
    expect(link.rel).toBe(detached ? "noreferrer" : "");
    const url = new URL(detached ? link.href : assign.mock.calls[0]![0], shellOrigin);
    expect(url.origin + url.pathname).toBe(
      mode.desktop ? pricingOrigin + "/zh/pricing/" : shellOrigin + handoff,
    );
    const bound = !mode.desktop && mode.state === "signed-in";
    expect(url.searchParams.get("expectedAppUserId")).toBe(bound ? "fixture-user" : null);
    expect(url.searchParams.get("requireAuth")).toBe(bound ? "1" : null);
    expect(url.searchParams.get("utm_source")).toBe("home-name");
  },
);

it.each([
  { path: "/pricing/annual", explicit: true, target: "/pricing/annual" },
  { path: "/plans/annual?billing=annual", explicit: false, target: "/plans/annual?billing=annual" },
  {
    path: "/pricing/?utm_content=header-link",
    explicit: false,
    target: "/zh/pricing",
    content: "header-link",
  },
  {
    path: "/zh/pricing/annual?utm_term=teams",
    explicit: true,
    target: "/zh/pricing/annual",
    term: "teams",
  },
])("keeps the signed-in handoff for $path", async ({ path, explicit, target, content, term }) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  const url = pricingOrigin + path;
  const { billing, assign } = fixture(explicit ? {} : { pricing: url });
  await billing.openCheckout({ entryId, ...(explicit && { url }) });
  expect(assign).toHaveBeenCalledTimes(1);
  const href = new URL(assign.mock.calls[0]![0], shellOrigin);
  expect(href.origin + href.pathname).toBe(shellOrigin + handoff);
  expect(href.searchParams.get("targetPath")).toBe(target);
  expect(href.searchParams.get("requireAuth")).toBe("1");
  expect(href.searchParams.get("expectedAppUserId")).toBe("fixture-user");
  expect(href.searchParams.get("od_entry_id")).toBe(entryId);
  expect(href.searchParams.get("utm_content")).toBe(content ?? null);
  expect(href.searchParams.get("utm_term")).toBe(term ?? null);
});

it.each(["/pricing-preview", "/pricing/annual?plan=plus", "/pricing/annual#plans"])(
  "keeps the direct destination when the handoff cannot preserve %s",
  async (path) => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const { billing, assign } = fixture();
    const target = new URL(pricingOrigin + path);
    await billing.openCheckout({ url: target.href });
    const href = new URL(assign.mock.calls[0]![0], shellOrigin);
    expect(href.origin + href.pathname + href.hash).toBe(
      target.origin + target.pathname + target.hash,
    );
    expect(href.searchParams.get("plan")).toBe(target.searchParams.get("plan"));
  },
);

it.each(["signed-out", "signed-in"] as const)(
  "routes the Motion launch offer to the console for a %s visitor",
  async (state) => {
    const campaigns = createCampaignAttribution();
    vi.stubGlobal("fetch", async () =>
      Response.json({ ...campaignFile, serverTime: "2026-12-10T12:00:00Z" }),
    );
    const { options, url } = fixture({ state, campaigns });
    const placement = "motion:launchModal";
    options.links = {
      ...options.links,
      billingConsole: "https://console.invalid/cloud/dashboard?billing=plan",
    };
    vi.stubGlobal("location", {
      ...location,
      href: `${shellOrigin}/motion/explore?utm_content=launch`,
      pathname: "/motion/explore",
    });
    const host = createBilling(options);
    const result = await host.openCheckout(
      {
        hookId: "bf_modal_image",
        entryId,
        attribution: { campaignId: "black_friday_2026", placement },
      },
      { name: "motion", trackingProduct: "openmotion" },
    );
    expect(result).toEqual({ ok: true, data: { opened: true } });
    const destination = url();
    expect(destination.origin + destination.pathname).toBe(
      "https://console.invalid/cloud/dashboard",
    );
    expect(Object.fromEntries(destination.searchParams)).toMatchObject({
      billing: "plan",
      od_entry_id: entryId,
      od_entry_source: "openmotion_manage_subscription",
      utm_campaign: "black_friday_2026",
      utm_medium: "modal",
      utm_content: "launch",
      od_bf_source_origin: shellOrigin,
      od_bf_source_path: "/motion/explore",
      od_bf_placement: "black_friday_modal",
    });
    expect(destination.searchParams.has("expectedAppUserId")).toBe(false);
  },
);

it("remembers native Motion campaign links without opening another page", async () => {
  const campaigns = createCampaignAttribution();
  vi.stubGlobal("fetch", async () =>
    Response.json({ ...campaignFile, serverTime: "2026-12-10T12:00:00Z" }),
  );
  await campaigns.refresh();
  const { billing, options, assign, open } = fixture({ campaigns });
  const product = { name: "motion", trackingProduct: "openmotion" };
  expect(
    billing.rememberCampaignCheckout(
      {
        hookId: "bf_hero",
        entryId,
        campaignId: "black_friday_2026",
        placement: "motion:explore.hero",
      },
      product,
    ),
  ).toEqual({ ok: true, data: null });
  expect(JSON.parse(options.storage.get("billing.pending-checkout", "session")!)).toMatchObject({
    fields: {
      entry_id: entryId,
      campaign_id: "black_friday_2026",
      placement: "motion:explore.hero",
    },
    scope: { accountId: "one", workspaceId: "A" },
  });
  expect(assign).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each([
  { id: entryId, placement: "sample:explore.hero", code: "INVALID_PARAMS" },
  { id: "invalid-entry", placement: "motion:explore.hero", code: "INVALID_PARAMS" },
  { id: entryId, placement: "motion:explore.hero", code: undefined },
])(
  "ignores invalid or expired native campaign entries ($placement, $id)",
  async ({ id, placement, code }) => {
    const campaigns = createCampaignAttribution();
    vi.stubGlobal("fetch", async () =>
      Response.json({ ...campaignFile, serverTime: "2026-12-12T00:00:00Z" }),
    );
    await campaigns.refresh();
    const { billing, options } = fixture({ campaigns });
    const result = billing.rememberCampaignCheckout(
      { hookId: "bf_hero", entryId: id, campaignId: "black_friday_2026", placement },
      { name: "motion", trackingProduct: "openmotion" },
    );
    expect(result).toMatchObject(code ? { ok: false, error: { code } } : { ok: true, data: null });
    expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
  },
);

it("uses the active Motion studio offer for the existing Free gate", async () => {
  const campaigns = createCampaignAttribution();
  vi.stubGlobal("fetch", async () =>
    Response.json({ ...campaignFile, serverTime: "2026-12-10T12:00:00Z" }),
  );
  const { billing, url } = fixture({ campaigns });
  await billing.openCheckout(
    { hookId: "studio_free_gate", entryId, attribution: { placement: "studio_free_gate" } },
    { name: "motion", trackingProduct: "openmotion" },
  );
  expect(Object.fromEntries(url().searchParams)).toMatchObject({
    targetPath: "/zh/pricing",
    od_entry_id: entryId,
    utm_campaign: "black_friday_2026",
  });
});

it("keeps the path, query and fragment from the registry for a product campaign click", async () => {
  const campaigns = createCampaignAttribution();
  vi.stubGlobal("fetch", async () =>
    Response.json({ ...campaignFile, serverTime: "2026-12-10T12:00:00Z" }),
  );
  const { billing, url } = fixture({
    campaigns,
    pricing: `${pricingOrigin}/plans/annual?offer=annual&source=studio#plans`,
  });
  await billing.openCheckout(
    {
      hookId: "bf_hero",
      entryId,
      attribution: { campaignId: "black_friday_2026", placement: "motion:explore.hero" },
    },
    { name: "motion", trackingProduct: "openmotion" },
  );
  const target = url();
  expect(target.origin + target.pathname + target.hash).toBe(`${pricingOrigin}/plans/annual#plans`);
  expect(Object.fromEntries(target.searchParams)).toMatchObject({
    offer: "annual",
    source: "studio",
    od_entry_id: entryId,
    utm_campaign: "black_friday_2026",
    utm_medium: "hero",
  });
});

const active = {
  id: "black_friday_2026",
  window: { startsAt: "2020-01-01T00:00:00Z", endsAt: "2035-01-01T00:00:00Z" },
  attribution: { utmCampaign: "winter", entrySource: "winter_campaign" },
  placements: { "shell.banner": { cta: { medium: "modal" } } },
};
const campaignResponse = (campaign = active) =>
  Response.json({ schemaVersion: 1, campaigns: [campaign] });
const campaignRequest = {
  hookId: "bf_banner",
  entryId,
  attribution: { campaignId: active.id, placement: "shell.banner" },
};

it.each([
  { name: "path", audience: { paths: ["/members/"], modes: ["web"] } },
  { name: "path prefix boundary", audience: { paths: ["/sample/star"] } },
  { name: "mode", audience: { paths: ["/sample/"], modes: ["desktop"] } },
  { name: "sign-in state", audience: { signedIn: "signed-in" } },
  {
    name: "placement mode",
    audience: { modes: ["web"] },
    placement: { cta: { medium: "modal" }, excludeModes: ["web"] },
  },
])(
  "uses evergreen attribution when the click misses the $name filter",
  async ({ audience, placement }) => {
    const campaigns = createCampaignAttribution();
    const campaign = {
      ...active,
      audience: { signedIn: "any", products: ["sample"], ...audience },
      ...(placement && { placements: { "shell.banner": placement } }),
    };
    vi.stubGlobal("fetch", async () => campaignResponse(campaign));
    await campaigns.refresh();
    const { billing, assign, track } = fixture({ state: "signed-out", campaigns });
    await billing.openCheckout(campaignRequest);
    const params = new URL(assign.mock.calls[0]![0], shellOrigin).searchParams;
    expect(params.get("utm_campaign")).toBeNull();
    expect(params.get("od_entry_source")).toBe("openmotion_manage_subscription");
    expect(params.get("utm_medium")).toBe("banner");
    const [product, click] = track.mock.calls[0]!;
    expect(product).toBe("home-name");
    expect(click).toMatchObject({
      event: "ui_click",
      properties: { entry_id: params.get("od_entry_id") },
    });
    expect(click.properties).not.toHaveProperty("campaign_id");
    expect(click.properties).not.toHaveProperty("placement");
  },
);

it.each([true, false])(
  "first campaign checkout waits for configuration, success = %s",
  async (ok) => {
    const campaigns = createCampaignAttribution();
    const gate = Promise.withResolvers<Response>();
    const send = vi.fn<typeof fetch>(() => gate.promise);
    vi.stubGlobal("fetch", send);
    const pending = campaigns.refresh();
    const { billing, assign, track } = fixture({ campaigns });
    const clicked = billing.openCheckout(campaignRequest);
    const callsWhilePending = assign.mock.calls.length;
    const campaign = {
      ...active,
      audience: { signedIn: "signed-in", paths: ["/sample/"], modes: ["web"] },
    };
    gate.resolve(ok ? campaignResponse(campaign) : new Response(null, { status: 503 }));
    await pending;
    expect(await clicked).toEqual({ ok: true, data: { opened: true } });
    expect(send).toHaveBeenCalledTimes(1);
    const params = new URL(assign.mock.calls[0]![0], shellOrigin).searchParams;
    expect(params.get("utm_campaign")).toBe(ok ? "winter" : null);
    expect(params.get("od_entry_source")).toBe(
      ok ? "winter_campaign" : "openmotion_manage_subscription",
    );
    expect(params.get("utm_medium")).toBe(ok ? "modal" : "banner");
    expect(callsWhilePending).toBe(0);
    const [, click] = track.mock.calls[0]!;
    expect(click).toMatchObject({
      event: "ui_click",
      properties: { entry_id: params.get("od_entry_id") },
    });
    expect(click.properties?.campaign_id).toBe(ok ? active.id : undefined);
  },
);

for (const [path, destination, accepted, handoffPath = path] of [
  ["/pricing/teams/", pricingOrigin, true],
  ["/zh/pricing", pricingOrigin, true],
  ["/plans/year", pricingOrigin, true],
  ["/dashboard/plan", "https://console.invalid", true],
  ["/cloud/dashboard/teams", "https://console.invalid", true, "/dashboard/teams"],
  ["/plans2", pricingOrigin, false],
  ["/dashboard2", "https://console.invalid", false],
  ["/dashboard/plan", pricingOrigin, false],
] as const) {
  it.each([
    ["", true],
    ["?utm_term=two+words&utm_content=x%26y&billing=team", true],
    ["?utm_source=old&utm_medium=old&utm_campaign=old&od_origin=old", true],
    ["?billing=team&custom=on", false],
    ["#plans", false],
  ] as const)(`routes ${destination}${path} with suffix %s`, async (query, supported) => {
    vi.stubGlobal("fetch", async () => campaignResponse());
    const { billing, url } = fixture();
    await billing.openCheckout({ url: destination + path + query });
    const target = url();
    const bound = accepted && supported;
    const direct = new URL(destination + path + query);
    expect(target.origin + target.pathname + target.hash).toBe(
      bound ? shellOrigin + handoff : direct.origin + direct.pathname + direct.hash,
    );
    expect(target.searchParams.get("expectedAppUserId")).toBe(bound ? "fixture-user" : null);
    expect(target.searchParams.get("requireAuth")).toBe(bound ? "1" : null);
    expect(target.searchParams.get("targetPath")).toBe(
      bound ? handoffPath + (query.includes("billing=team") ? "?billing=team" : "") : null,
    );
    expect(target.searchParams.get("utm_term")).toBe(direct.searchParams.get("utm_term"));
    expect(target.searchParams.get("utm_content")).toBe(direct.searchParams.get("utm_content"));
  });
}

it.each([
  [
    "intersection",
    {
      products: ["z", "sample"],
      paths: ["/p", "/sample/"],
      modes: ["web", "desktop"],
      signedIn: true,
    },
    ["desktop"],
    true,
  ],
  ["product", { products: ["z"] }, [], false],
  ["segment", { paths: ["/sam"] }, [], false],
  ["root", { paths: ["/"] }, [], true],
  ["mode", { modes: ["embedded"] }, [], false],
  ["guest", { signedIn: false }, [], false],
  ["placement", { modes: ["web"] }, ["web"], false],
] as const)(
  "matches campaign audience and placement for %s",
  async (_, audience, excludeModes, matches) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        schemaVersion: 1,
        campaigns: [
          {
            ...active,
            audience,
            placements: { "shell.banner": { excludeModes } },
          },
        ],
      }),
    );
    const { billing, campaigns, url, track } = fixture();
    await campaigns.refresh();
    await billing.openCheckout(campaignRequest);
    expect(url().searchParams.get("utm_campaign")).toBe(matches ? "winter" : null);
    expect(track.mock.lastCall?.[1].properties?.campaign_id).toBe(matches ? active.id : undefined);
  },
);

for (const [source, request] of [
  ["selected campaign", campaignRequest],
  ["default header", {}],
  ["header hook", { hookId: "header_pricing", entryId }],
] as const) {
  it.each(["before", "pending", "ready"])(
    `attributes a ${source} click once, config %s`,
    async (phase) => {
      const gate = Promise.withResolvers<Response>();
      const send = vi.fn<typeof fetch>(() => gate.promise);
      vi.stubGlobal("fetch", send);
      const { billing, campaigns, assign, track, url } = fixture();
      if (phase === "pending") void campaigns.refresh();
      if (phase === "ready") {
        gate.resolve(campaignResponse());
        await campaigns.refresh();
      }
      const at = "2026-12-05T01:02:03.000Z";
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(at));
      const clicked = billing.openCheckout(request);
      vi.setSystemTime(Date.now() + 1000);
      expect(assign).toHaveBeenCalledTimes(phase === "ready" ? 1 : 0);
      gate.resolve(campaignResponse());
      await clicked;
      expect(send).toHaveBeenCalledOnce();
      expect(assign).toHaveBeenCalledOnce();
      expect(track).toHaveBeenCalledOnce();
      const params = url().searchParams;
      expect(params.get("utm_campaign")).toBe("winter");
      expect(params.get("od_entry_at")).toBe(at);
      const generated = expect.any(String);
      expect(params.get("od_entry_id")).toEqual("entryId" in request ? entryId : generated);
      expect(track.mock.lastCall?.[1].properties).toMatchObject({
        entry_id: params.get("od_entry_id"),
        campaign_id: active.id,
      });
    },
  );
}

it("keeps default header attribution when a late campaign excludes the audience", async () => {
  const campaign = { ...active, audience: { products: ["other"] } };
  vi.stubGlobal("fetch", async () => campaignResponse(campaign));
  const { billing, track, url } = fixture();
  await billing.openCheckout({});
  expect(url().searchParams.get("utm_campaign")).toBeNull();
  expect(track.mock.lastCall?.[1].properties).not.toHaveProperty("campaign_id");
});

it.each([
  "A-A",
  "A-B",
  "B-A",
  "A-A-other-user",
  "A-B-during-fetch",
  "account-during-fetch",
  "binding-during-fetch",
])("checks checkout and return ownership for %s", async (transition) => {
  const gate = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => gate.promise);
  vi.stubGlobal("document", { addEventListener() {} });
  const { billing, options, view, assign, track } = fixture();
  if (transition === "B-A") view.account.workspace.id = "B";
  const clicked = billing.openCheckout({
    ...campaignRequest,
    attribution: { ...campaignRequest.attribution, userPlan: "plus" },
  });
  if (transition === "A-B-during-fetch") {
    view.account.workspace.id = "B";
    view.billing.plan = "max";
  }
  if (transition === "account-during-fetch") view.account.user.id = "two";
  if (transition === "binding-during-fetch") view.appUserId = "app-two";
  gate.resolve(campaignResponse());
  const result = await clicked;
  const canceled = transition.endsWith("during-fetch");
  expect(result).toEqual({ ok: true, data: { opened: !canceled } });
  expect(assign).toHaveBeenCalledTimes(canceled ? 0 : 1);
  expect(options.storage.get("billing.pending-checkout", "session") === null).toBe(canceled);
  expect(track).toHaveBeenCalledTimes(canceled ? 0 : 1);
  if (transition === "A-B") view.account.workspace.id = "B";
  if (transition === "B-A") view.account.workspace.id = "A";
  if (transition === "A-A-other-user") view.account.user.id = "two";
  view.billing.plan = "max";
  createBilling(options).start();
  await vi.waitFor(() => expect(options.catalogChanged).toHaveBeenCalledTimes(canceled ? 0 : 1));
  expect(
    track.mock.calls
      .filter(([, event]) => event.event === "entitlement_refresh_result")
      .map(([, event]) => [event.properties?.plan_before, event.properties?.plan_after]),
  ).toEqual(transition === "A-A" ? [["plus", "max"]] : []);
});

it("attributes a Motion checkout return to Motion after the shell home switches to Game", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  vi.stubGlobal("document", { addEventListener() {} });
  const { billing, options, track, view } = fixture();
  const motion = { name: "motion", trackingProduct: "openmotion" };
  expect(await billing.openCheckout({ hookId: "header_pricing", entryId }, motion)).toEqual({
    ok: true,
    data: { opened: true },
  });
  expect(JSON.parse(options.storage.get("billing.pending-checkout", "session")!)).toMatchObject({
    product: "openmotion",
    fields: { entry_id: entryId, user_plan: "plus" },
    scope: { accountId: "one", workspaceId: "A" },
  });
  view.billing.plan = "max";
  const hosted = createBilling({
    ...options,
    homeProduct: () => ({ name: "game", trackingProduct: "opengame" }),
  });
  hosted.start();
  await vi.waitFor(() => expect(options.catalogChanged).toHaveBeenCalledOnce());
  expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
  const revalidate = vi.spyOn(options.session, "revalidate").mockImplementation(() => {});
  hosted.focus();
  await vi.waitFor(() => expect(revalidate).toHaveBeenCalledOnce());
  expect(options.catalogChanged).toHaveBeenCalledOnce();
  expect(
    track.mock.calls.filter(([, event]) => event.event === "entitlement_refresh_result"),
  ).toEqual([
    [
      "openmotion",
      expect.objectContaining({
        properties: expect.objectContaining({
          entry_id: entryId,
          plan_before: "plus",
          plan_after: "max",
        }),
      }),
    ],
  ]);
});

it("compares the plan from the click even when the same workspace refreshes during configuration", async () => {
  const gate = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => gate.promise);
  vi.stubGlobal("document", { addEventListener() {} });
  const { billing, options, view, track } = fixture();
  const clicked = billing.openCheckout(campaignRequest);
  view.billing.plan = "pro";
  gate.resolve(campaignResponse());
  expect(await clicked).toEqual({ ok: true, data: { opened: true } });
  view.billing.plan = "max";
  createBilling(options).start();
  await vi.waitFor(() =>
    expect(track.mock.lastCall?.[1]).toMatchObject({
      event: "entitlement_refresh_result",
      properties: { plan_before: "plus", plan_after: "max" },
    }),
  );
});

it.each([true, false])(
  "reports a blocked desktop window before saving checkout, pending = %s",
  async (pending) => {
    const gate = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => gate.promise);
    const { billing, campaigns, options, track, open } = fixture({ desktop: true });
    open.mockReturnValue(null);
    if (!pending) {
      gate.resolve(campaignResponse());
      await campaigns.refresh();
    }
    const clicked = billing.openCheckout(campaignRequest);
    gate.resolve(campaignResponse());
    expect(await clicked).toEqual({ ok: true, data: { opened: false } });
    expect(open).toHaveBeenCalledTimes(1);
    expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
    expect(track).not.toHaveBeenCalled();
  },
);

it.each(["workspace changed", "window closed", "navigation denied"])(
  "releases a reserved window when %s",
  async (reason) => {
    const gate = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => gate.promise);
    const { billing, view, popup, link, options, track } = fixture({ desktop: true });
    const clicked = billing.openCheckout(campaignRequest);
    if (reason === "workspace changed") view.account.workspace.id = "B";
    if (reason === "window closed") popup.closed = true;
    if (reason === "navigation denied")
      link.click.mockImplementation(() => {
        throw new DOMException("Navigation denied", "SecurityError");
      });
    gate.resolve(campaignResponse());
    expect(await clicked).toEqual({ ok: true, data: { opened: false } });
    expect(popup.close).toHaveBeenCalledTimes(1);
    expect(link.click).toHaveBeenCalledTimes(reason === "navigation denied" ? 1 : 0);
    expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
    expect(track).not.toHaveBeenCalled();
  },
);

it("preserves an internal Pricing callback on a native host and remembers only after navigation", async () => {
  const pricing = "/beta/settings?from=header#plans";
  const { options, open, assign } = fixture({ pricing });
  const invoke = vi.fn<() => Promise<unknown>>(async () => ({ ok: true }));
  options.desktop = { hasMethod: () => true, invoke, subscribe: () => undefined };
  const callback = vi.fn<(href: string, remember: () => void) => void>();
  const billing = createBilling(options);
  const result = await billing.openCheckout(
    { url: pricing },
    options.homeProduct(),
    () => true,
    undefined,
    callback,
  );
  expect(result).toEqual({ ok: true, data: { opened: true } });
  expect(callback).toHaveBeenCalledTimes(1);
  expect(new URL(callback.mock.calls[0]![0]).pathname).toBe("/beta/settings");
  expect(invoke).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
  callback.mock.calls[0]![1]();
  expect(options.storage.get("billing.pending-checkout", "session")).not.toBeNull();
});

const game = { name: "game", trackingProduct: "opengame" };

function gameFixture() {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  const fixtureState = fixture();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  fixtureState.billing.start();
  Object.assign(location, {
    href: shellOrigin + "/studios/game/editor/g1?chat=thread#message",
    pathname: "/studios/game/editor/g1",
  });
  const focus = () => fixtureState.browser.dispatchEvent(new Event("focus"));
  const results = () =>
    fixtureState.track.mock.calls.filter(
      ([, event]) => event.event === "entitlement_refresh_result",
    );
  return { ...fixtureState, doc, focus, results };
}

it.each([
  { scenario: "purchase", plan: "max", reload: false },
  { scenario: "cancel", plan: "plus", reload: false },
  { scenario: "reload", plan: "max", reload: true },
])("keeps Game mounted and refreshes the plan on $scenario", async ({ plan, reload }) => {
  const { billing, view, options, link, popup, assign, focus, results } = gameFixture();
  expect(await billing.openCheckout({ entryId }, game)).toEqual({
    ok: true,
    data: { opened: true },
  });
  expect(popup.opener).toBeNull();
  expect(link.click).toHaveBeenCalledOnce();
  expect(new URL(link.href).searchParams.get("expectedAppUserId")).toBe("fixture-user");
  expect(link.href).not.toContain("thread");
  expect(assign).not.toHaveBeenCalled();
  vi.mocked(options.session.getAccount).mockImplementationOnce(async () => {
    view.billing = { available: true, plan };
    return view.account;
  });
  if (reload) createBilling(options).start();
  else focus();
  await vi.waitFor(() =>
    expect(results()).toEqual([
      [
        "opengame",
        {
          event: "entitlement_refresh_result",
          properties: expect.objectContaining({
            outcome: "success",
            entry_id: entryId,
            plan_before: "plus",
            plan_after: plan,
          }),
        },
      ],
    ]),
  );
  expect(options.catalogChanged).toHaveBeenCalledOnce();
  expect(options.session.getAccount).toHaveBeenCalledWith(true);
  expect(vi.mocked(options.summaryChanged).mock.calls).toEqual(
    plan === "plus" ? [[{ available: true, plan }]] : [],
  );
  expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
});

it("reserves the Game upgrade tab only when the dialog is accepted", async () => {
  const { billing, open, link, popup, assign, focus, results } = gameFixture();
  expect(
    billing.openUpgrade({ mode: "upgrade", hookId: "studio_free_gate", entryId }, game),
  ).toEqual({ ok: true, data: { opened: true } });
  expect(open).not.toHaveBeenCalled();
  billing.accept();
  expect(open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(popup.opener).toBeNull();
  expect(billing.snapshot()).toBeNull();
  await vi.waitFor(() => expect(link.click).toHaveBeenCalledOnce());
  expect(new URL(link.href).searchParams.get("expectedAppUserId")).toBe("fixture-user");
  expect(assign).not.toHaveBeenCalled();
  focus();
  await vi.waitFor(() =>
    expect(results()[0]?.[1].properties).toMatchObject({
      entry_id: entryId,
      hook_id: "studio_free_gate",
    }),
  );
});

it.each(["signed-out", "reauth-required", "account", "workspace"] as const)(
  "discards the Game checkout on focus after a change to %s",
  async (change) => {
    const { billing, options, view, focus, results } = gameFixture();
    await billing.openCheckout({ entryId }, game);
    if (change === "workspace") view.account.workspace.id = "B";
    else if (change === "account") view.account.user.id = "two";
    else view.account.state = change;
    focus();
    expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
    expect(options.session.getAccount).not.toHaveBeenCalled();
    expect(options.summaryChanged).not.toHaveBeenCalled();
    expect(results()).toEqual([]);
  },
);

it("ignores hidden focus and consumes a visible Game return once across overlapping events", async () => {
  const { billing, options, doc, focus, results } = gameFixture();
  await billing.openCheckout({ entryId }, game);
  doc.visibilityState = "hidden";
  focus();
  expect(options.session.getAccount).not.toHaveBeenCalled();
  expect(options.storage.get("billing.pending-checkout", "session")).not.toBeNull();
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  focus();
  await vi.waitFor(() => expect(results()).toHaveLength(1));
  focus();
  expect(options.session.getAccount).toHaveBeenCalledTimes(1);
  expect(options.summaryChanged).toHaveBeenCalledOnce();
  expect(options.catalogChanged).toHaveBeenCalledOnce();
});

it.each(["logout", "workspace"] as const)(
  "does not report the old plan after %s during refresh",
  async (change) => {
    const { billing, options, focus, view, results } = gameFixture();
    await billing.openCheckout({ entryId }, game);
    const aborted = vi.spyOn(options.session, "abortedReads");
    focus();
    expect(options.session.getAccount).toHaveBeenCalledWith(true);
    if (change === "logout") aborted.mockReturnValue(1);
    else view.account.workspace.id = "B";
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledTimes(2));
    expect(options.summaryChanged).not.toHaveBeenCalled();
    expect(results()).toEqual([]);
  },
);

it("leaves Game in place without recording a checkout when the browser blocks the tab", async () => {
  const { billing, options, open, assign } = fixture();
  open.mockReturnValue(null);
  expect(await billing.openCheckout({}, game)).toEqual({ ok: true, data: { opened: false } });
  expect(assign).not.toHaveBeenCalled();
  expect(options.storage.get("billing.pending-checkout", "session")).toBeNull();
});

it("verifies OGSD billing before leaving the reserved tab and again on return", async () => {
  const pricing = "/settings/subscription";
  const { options, link, popup, assign } = fixture({ pricing });
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockImplementation(async () =>
      Response.json({ billing: { plan: "team" }, upgradeHandoffEnabled: true }),
    );
  vi.stubGlobal("fetch", send);
  const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true });
  const checkout = () => billing.openCheckout({ hookId: "header_pricing", url: pricing }, game);
  expect(await checkout()).toMatchObject({ data: { opened: false } });
  expect(popup.close).toHaveBeenCalledOnce();
  expect(link.click).not.toHaveBeenCalled();
  expect(await checkout()).toMatchObject({ data: { opened: true } });
  expect(new URL(link.href).pathname).toBe(pricing);
  expect(assign).not.toHaveBeenCalled();
  billing.focus();
  await vi.waitFor(() =>
    expect(options.summaryChanged).toHaveBeenCalledWith({ available: true, plan: "team" }),
  );
  expect(send.mock.calls.map(([url]) => url)).toEqual(
    Array(3).fill(ogsdApi + "/account/billing?refresh=true"),
  );
});

function boundGame(origin: string, pairedGame?: boolean) {
  const pricing = "/settings/subscription";
  const { options, open, assign } = fixture({ pricing, mountedGame: true });
  const url = new URL(ogsdBase, origin);
  vi.stubGlobal("location", { origin, pathname: url.pathname, assign });
  vi.stubGlobal("document", { baseURI: url.href, querySelector: () => null });
  bindGameDocument(options.session, document, pairedGame);
  const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true, pairedGame });
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  send.mockResolvedValueOnce(
    Response.json({
      authenticated: true,
      user: { id: "user 1" },
      activeWorkspace: { id: "team/A", name: "A", role: "owner" },
    }),
  );
  return { billing, pricing, send, open, assign, session: options.session };
}

it.each([
  [ogsdOrigin, undefined],
  [productionOrigin, true],
  [productionOrigin, false],
] as const)(
  "binds Game billing on mount and remount at %s (paired %s)",
  async (origin, pairedGame) => {
    const { billing, send } = boundGame(origin, pairedGame);
    for (const balance of ["12", "10"]) {
      const mounted = createProductBridge(game.name, [billing.provider(game, () => true)]);
      const quota = { remainingPercent: 50, resetsAt: null };
      send.mockResolvedValueOnce(
        Response.json({
          billing: { plan: "team", balanceUsd: balance, quota: { ...quota, kind: "5h" } },
        }),
      );
      await expect(mounted.bridge.invoke("billing@1", "getSummary", {})).resolves.toEqual({
        ok: true,
        data: { available: true, plan: "team", balance, quota: { ...quota, window: "5h" } },
      });
      const [input, init] = send.mock.calls.at(-1)!;
      expect(new URL(String(input), origin).href).toBe(
        origin + (pairedGame === false ? "" : ogsdDual) + ogsdApi + "/account/billing",
      );
      const headers = new Headers(init?.headers);
      expect(headers.get("x-od-game-user")).toBe("user%201");
      expect(headers.get("x-od-game-workspace")).toBe("team%2FA");
      mounted.close();
    }
    expect(send).toHaveBeenCalledTimes(3);
  },
);

it.each(["guest", "blocked", "login", "failed", "expired", "disabled"])(
  "limits unbound paired header Pricing to a confirmed guest (%s)",
  async (mode) => {
    const pricing = "/settings/subscription";
    const { options, popup, open, assign, link } = fixture({ pricing, mountedGame: true });
    const billing = createBilling({
      ...options,
      service: ogsdApi,
      ogsdGame: true,
      pairedGame: true,
    });
    const signedIn = {
      authenticated: true,
      user: { id: "user", appUserId: "app" },
      activeWorkspace: { id: "ws", name: "Team", role: "owner", externalWorkspaceId: "external" },
    };
    const reads: string[] = [];
    let refresh = false;
    vi.stubGlobal("fetch", async (input: string) => {
      reads.push(input);
      if (input.includes("/account/billing"))
        return Response.json({ billing: { plan: "free" }, upgradeHandoffEnabled: true });
      if (refresh && mode === "failed") return new Response(null, { status: 503 });
      if (refresh ? mode === "login" : mode === "expired") return Response.json(signedIn);
      return Response.json(mode === "disabled" ? { upgradeHandoffEnabled: false } : {}, {
        status: 401,
      });
    });
    await billing.getSummary();
    const checkout = () => billing.openCheckout({ hookId: "header_pricing", url: pricing }, game);
    const guest = mode !== "expired" && mode !== "disabled";
    expect(billing.game?.guestPricing()).toBe(guest);
    if (mode === "blocked") open.mockReturnValue(null);
    refresh = true;
    const opened = mode === "guest" || mode === "blocked";
    expect(await checkout()).toMatchObject({ data: { opened } });
    expect(popup.close).toHaveBeenCalledTimes(opened ? 0 : 1);
    expect(reads.filter((path) => path.includes("/account/billing"))).toHaveLength(
      mode === "expired" ? 1 : 0,
    );
    expect(billing.game?.guestPricing()).toBe(opened);
    if (mode === "expired") await checkout();
    expect(assign).toHaveBeenCalledTimes(mode === "blocked" ? 1 : 0);
    expect(link.click).toHaveBeenCalledTimes(mode === "guest" ? 1 : 0);
    if (!opened) return;
    const url = new URL(link.href || assign.mock.calls[0]![0], shellOrigin);
    expect(url.origin + url.pathname).toBe(shellOrigin + handoff);
    expect(url.searchParams.get("targetPath")).toBe("/zh/pricing");
    for (const key of ["requireAuth", "expectedAppUserId", "expectedExternalWorkspaceId"])
      expect(url.searchParams.has(key)).toBe(false);
  },
);

it.each(["same", "changed", "missing", "account"])(
  "binds shared Game header Pricing to the verified external identity (%s)",
  async (mode) => {
    const pricing = "/settings/subscription";
    const { options, link, popup, assign } = fixture({ pricing, mountedGame: true });
    const billing = createBilling({
      ...options,
      service: ogsdApi,
      ogsdGame: true,
      pairedGame: true,
    });
    vi.stubGlobal(
      "location",
      new URL(
        "/studios/game?chat=thread&game=abc&token=drop&view=x&view=y&scene=%2Fbad&task=..#fragment",
        shellOrigin,
      ),
    );
    let refresh = false;
    vi.stubGlobal("fetch", async (input: string) => {
      if (input.includes("/account/billing"))
        return Response.json({ billing: { plan: "free" }, upgradeHandoffEnabled: true });
      return Response.json({
        authenticated: true,
        user: { id: "user", appUserId: refresh && mode === "account" ? "other" : "app" },
        activeWorkspace: {
          id: "team",
          name: "Team",
          role: "owner",
          externalWorkspaceId:
            mode === "missing" ? undefined : refresh && mode === "changed" ? "other" : "external",
        },
      });
    });
    await billing.getSummary();
    refresh = true;
    const result = await billing.openCheckout({ hookId: "header_pricing", url: pricing }, game);
    expect(result).toMatchObject({ data: { opened: mode === "same" } });
    expect(assign).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledTimes(mode === "same" ? 0 : 1);
    expect(link.click).toHaveBeenCalledTimes(mode === "same" ? 1 : 0);
    if (mode !== "same") return;
    const url = new URL(link.href);
    expect(url.origin + url.pathname).toBe(shellOrigin + handoff);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      targetPath: "/zh/pricing",
      requireAuth: "1",
      expectedAppUserId: "app",
      expectedExternalWorkspaceId: "external",
      studioReturnPage: "/studios/game?game=abc&chat=thread",
      od_entry_source: "header_pricing",
    });
  },
);

it("blocks standalone Game checkout, billing writes and cross-product publishing", async () => {
  const { billing, pricing, send, open, assign, session } = boundGame(productionOrigin, false);
  await session.getAccount();
  expect(await billing.openCheckout({ url: pricing }, game)).toMatchObject({
    data: { opened: false },
  });
  expect(open).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  for (const path of ["/account/billing", "/web-publish/motion/a", "/web-publish/design/a"])
    await expect(shellFetch(ogsdApi + path, { method: "POST" })).rejects.toMatchObject({
      name: "AbortError",
    });
  expect(send).toHaveBeenCalledOnce();
});

it.each([
  "/pricing",
  "/settings/subscription?return_to=https://else.invalid",
  "/settings/subscription#x",
  "//else.invalid/settings/subscription",
  "https://else.invalid/settings/subscription",
])("refuses unregistered mounted Game checkout %s even with a blocked popup", async (url) => {
  const { billing, session, send, open } = boundGame(ogsdOrigin);
  await session.getAccount();
  open.mockReturnValue(null);
  expect(await billing.openCheckout({ hookId: "header_pricing", url }, game)).toMatchObject({
    ok: false,
    error: { code: "POLICY_DENIED" },
  });
  expect(open).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});

const gameIdentity = (id: string) =>
  Response.json({
    authenticated: true,
    user: { id: "user" },
    activeWorkspace: { id, name: "team", role: "owner" },
  });

it("joins the header and SDK reads and discards an old workspace response", async () => {
  const { options } = fixture({ mountedGame: true });
  const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true });
  const delayed = Promise.withResolvers<Response>();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(gameIdentity("a"))
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce(gameIdentity("b"))
    .mockResolvedValueOnce(
      Response.json({ billing: { plan: "free", balanceUsd: "0" }, upgradeHandoffEnabled: false }),
    );
  vi.stubGlobal("fetch", send);
  billing.start();
  const first = billing.getSummary();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  await options.session.getAccount(true);
  expect(billing.game?.snapshot().billing.available).toBe(false);
  await vi.waitFor(() => expect(billing.game?.snapshot().billing.balance).toBe("0"));
  delayed.resolve(
    Response.json({ billing: { plan: "team", balanceUsd: "25" }, upgradeHandoffEnabled: true }),
  );
  await expect(first).resolves.toEqual({ available: false });
  expect(billing.game?.snapshot()).toEqual({
    billing: { available: true, plan: "free", balance: "0" },
    upgradeHandoffEnabled: false,
  });
  expect(send).toHaveBeenCalledTimes(4);
});

it("aborts a superseded Game read and shares the forced result with its callers", async () => {
  const { options } = fixture({ mountedGame: true });
  const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true });
  const delayed = Promise.withResolvers<Response>();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(gameIdentity("a"))
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce(gameIdentity("a"))
    .mockResolvedValueOnce(
      Response.json({ billing: { plan: "plus", balanceUsd: "10" }, upgradeHandoffEnabled: true }),
    );
  vi.stubGlobal("fetch", send);
  const first = billing.getSummary();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const fresh = await billing.getSummary(true);
  expect(send.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  expect(fresh).toEqual({ available: true, plan: "plus", balance: "10" });
  await expect(first).resolves.toEqual(fresh);
  delayed.resolve(Response.json({ billing: { plan: "free" } }));
  await delayed.promise;
  expect(billing.game?.snapshot().billing).toBe(fresh);
});

it("forces both mounted Game reads on a Pricing click and checkout return", async () => {
  const pricing = "/settings/subscription";
  const { options } = fixture({ mountedGame: true, pricing });
  const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true });
  const send = vi.fn<typeof fetch>(async (input) =>
    String(input).includes("/account/summary")
      ? gameIdentity("a")
      : Response.json({ billing: { plan: "free" }, upgradeHandoffEnabled: true }),
  );
  vi.stubGlobal("fetch", send);
  await billing.getSummary();
  send.mockClear();
  expect(
    await billing.openCheckout({ hookId: "header_pricing", url: pricing }, game),
  ).toMatchObject({ data: { opened: true } });
  billing.focus();
  await vi.waitFor(() => expect(options.summaryChanged).toHaveBeenCalledOnce());
  const forced = [
    ogsdApi + "/account/summary?refresh=true",
    ogsdApi + "/account/billing?refresh=true",
  ];
  expect(send.mock.calls.map(([url]) => String(url))).toEqual([...forced, ...forced]);
});

it.each([true, false])(
  "reserves a tab synchronously and only falls back for an active Game checkout (isActive %s)",
  async (isActive) => {
    const pricing = "/settings/subscription";
    const { options, open, assign, track } = fixture({ pricing });
    const exitToBilling = vi.fn<(onNavigated?: () => void) => void>();
    const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true, exitToBilling });
    const send = vi.fn<typeof fetch>(async () =>
      Response.json({ billing: { plan: "free" }, upgradeHandoffEnabled: true }),
    );
    vi.stubGlobal("fetch", send);
    open.mockReturnValue(null);
    const result = billing.openCheckout({ hookId: "failure_card_topup" }, game, () => isActive);
    expect(open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(exitToBilling).not.toHaveBeenCalled();
    await expect(result).resolves.toMatchObject({ data: { opened: isActive } });
    expect(send).toHaveBeenCalledOnce();
    expect(exitToBilling).toHaveBeenCalledTimes(isActive ? 1 : 0);
    expect(assign).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    exitToBilling.mock.calls[0]?.[0]?.();
    expect(track).toHaveBeenCalledTimes(isActive ? 1 : 0);
  },
);

it.each(["closed", "inaccessible"])(
  "offers a verified Game link if the reserved tab becomes %s without forcing the editor to leave",
  async (reason) => {
    const { options, popup, link, assign } = fixture({ pricing: "/settings/subscription" });
    const exitToBilling = vi.fn<() => void>();
    const billing = createBilling({ ...options, service: ogsdApi, ogsdGame: true, exitToBilling });
    vi.stubGlobal("fetch", async () =>
      Response.json({ billing: { plan: "free" }, upgradeHandoffEnabled: true }),
    );
    const pending = billing.openCheckout({ hookId: "failure_card_topup" }, game);
    if (reason === "closed") popup.closed = true;
    else
      link.click.mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });
    expect(await pending).toMatchObject({ data: { opened: false } });
    expect(billing.game?.snapshot().popupBlocked).toBe(true);
    expect(exitToBilling).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  },
);

const boundContext = {
  appUserId: "fixture-user",
  workspaceId: "A",
  externalWorkspaceId: "team",
  billingReturnContext: "fixture_context",
};
function studioFixture(app = studioMotion, guest = false) {
  const f = fixture({ state: guest ? "signed-out" : "signed-in" });
  Object.assign(f.view, { loading: false, externalWorkspaceId: "team" });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(boundContext));
  vi.stubGlobal("fetch", fetcher);
  Object.assign(location, {
    pathname: app.home + "editor/demo",
    search: "?task=12&tab=a&tab=b&code=private&billingReturn=0&next=bad",
    hash: "#project/42",
  });
  return {
    ...f,
    fetcher,
    billing: createBilling({
      ...f.options,
      studio: app.studio,
      ogsdGame: app === studioGame,
      pairedGame: false,
      links: studioLinks(undefined, app.studio),
    }),
  };
}
it.each([studioGame, studioMotion])(
  "links $studio guests directly to localized public pricing",
  async (app) => {
    const f = studioFixture(app, true);
    const link = f.billing.headerPricingLink(f.options.homeProduct(), entryId)!;
    expect(link.href).toContain(shellOrigin + "/zh/pricing/?");
    await f.billing.openCheckout({ hookId: "header_pricing" });
    expect(f.url().pathname).toBe("/zh/pricing/");
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each([studioGame, studioMotion])(
  "binds the $studio dashboard to the active team and safe business page",
  async (app) => {
    const f = studioFixture(app);
    expect(await f.billing.openCheckout({ hookId: "settings_subscription" })).toMatchObject({
      data: { opened: true },
    });
    const [url, init] = f.fetcher.mock.calls[0]!;
    expect(url).toBe(app.services.product + "/account/billing-context");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    expect(JSON.parse(String(init!.body))).toEqual({
      expectedAppUserId: "fixture-user",
      expectedWorkspaceId: "A",
      billingReturnTo: shellOrigin + app.home + "editor/demo?billingReturn=1&task=12",
    });
    expect(f.url().href).toBe(
      shellOrigin +
        "/cloud/dashboard?billing=plan&workspaceId=team&billingReturnContext=fixture_context",
    );
  },
);
it.each([400, 401, 403, 404, 409, 501, 503])(
  "never falls back on a context rejection (%s)",
  async (status) => {
    const f = studioFixture();
    f.fetcher.mockResolvedValue(new Response(null, { status }));
    expect(await f.billing.openCheckout({})).toMatchObject({ data: { opened: false } });
    expect(f.assign).not.toHaveBeenCalled();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  },
);
it.each([studioGame, studioMotion])(
  "uses the legacy $studio handoff only when the service lacks the route",
  async (app) => {
    const f = studioFixture(app);
    f.fetcher.mockResolvedValue(
      new Response("404 Not Found", { status: 404, headers: { "x-od-legacy-billing": "1" } }),
    );
    await f.billing.openCheckout({});
    expect(f.url().pathname).toBe(app.services.auth + "/upgrade-handoff");
    expect(f.url().searchParams.get("expectedAppUserId")).toBe("fixture-user");
    expect(f.url().searchParams.get("expectedExternalWorkspaceId")).toBe("team");
    expect(f.url().searchParams.get("targetPath")).toBe(
      app === studioGame ? "/dashboard?billing=plan" : "/pricing",
    );
  },
);
it.each([
  { workspaceId: "other" },
  { externalWorkspaceId: "other" },
  { appUserId: "other" },
  { billingReturnContext: "bad&redirect" },
])("rejects mismatched context %j", async (patch) => {
  const f = studioFixture();
  f.fetcher.mockResolvedValue(Response.json({ ...boundContext, ...patch }));
  await f.billing.openCheckout({});
  expect(f.assign).not.toHaveBeenCalled();
});
it("cancels an in-flight or modal Studio upgrade when the account changes", async () => {
  const f = studioFixture();
  f.billing.openUpgrade({ mode: "upgrade", hookId: "team" });
  f.fetcher.mockClear();
  f.view.account.workspace.id = "B";
  f.billing.accept();
  expect(f.fetcher).not.toHaveBeenCalled();
  f.view.account.workspace.id = "A";
  const pending = f.billing.openCheckout({});
  f.view.appUserId = "other";
  await pending;
  expect(f.assign).not.toHaveBeenCalled();
});

it.each(["offline", "timeout", "unreadable", "recheck", "missing-workspace", "not-owner"])(
  "closes a reserved Game tab on %s without starting another checkout",
  async (failure) => {
    const f = studioFixture(studioGame);
    if (failure === "offline" || failure === "timeout")
      f.fetcher.mockRejectedValue(new DOMException(failure, "TimeoutError"));
    if (failure === "unreadable") f.fetcher.mockResolvedValue(new Response("{"));
    if (failure === "recheck")
      vi.spyOn(f.options.session, "getAccount").mockRejectedValue(new TypeError("offline"));
    if (failure === "not-owner") Object.assign(f.view.account.workspace, { role: "viewer" });
    if (failure === "missing-workspace") {
      Object.assign(f.view, { externalWorkspaceId: undefined });
      f.fetcher.mockResolvedValue(
        new Response("404 Not Found", { status: 404, headers: { "x-od-legacy-billing": "1" } }),
      );
    }
    expect(
      await f.billing.openCheckout({}, { name: "game", trackingProduct: "game" }),
    ).toMatchObject({ data: { opened: false } });
    expect(f.fetcher).toHaveBeenCalledTimes(failure === "not-owner" ? 0 : 1);
    expect(f.popup.close).toHaveBeenCalledOnce();
    expect(f.link.click).not.toHaveBeenCalled();
    expect(f.assign).not.toHaveBeenCalled();
  },
);

it("keeps subscription actions bound even with a pricing URL and stays in the editor if popups are blocked", async () => {
  const f = studioFixture(studioGame);
  f.open.mockReturnValue(null);
  const result = await f.billing.openCheckout(
    { url: "/pricing/", hookId: "settings_subscription" },
    { name: "game", trackingProduct: "game" },
  );
  expect(result).toMatchObject({ data: { opened: false } });
  expect(f.assign).not.toHaveBeenCalled();
  expect(f.fetcher).toHaveBeenCalledOnce();
});
it("does not treat a product hook as a public header link or a business 404 as an absent service", async () => {
  const f = studioFixture();
  f.fetcher.mockResolvedValue(
    Response.json(
      { code: "workspace_not_found" },
      { status: 404, headers: { "x-od-legacy-billing": "1" } },
    ),
  );
  expect(
    await f.billing.openCheckout({ hookId: "header_pricing", url: "/pricing/" }),
  ).toMatchObject({ data: { opened: false } });
  expect(f.fetcher).toHaveBeenCalledOnce();
  expect(f.assign).not.toHaveBeenCalled();
});
