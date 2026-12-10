import { createHmac, randomBytes } from "node:crypto";
import { test as base, type BrowserContext, type Page } from "@playwright/test";

const origin = "https://traffic-drill.invalid";
const visitorCookie = "__Host-od-vid";
const cookieAttributes = "Path=/; HttpOnly; Secure; SameSite=Lax";
type Consent = { visitor: boolean; account: boolean };
type Fact = {
  visitor: string | null;
  session: string;
  verifiedAccount: string | null;
  canBackfill: boolean;
};

const both: Consent = { visitor: true, account: true };
const neither: Consent = { visitor: false, account: false };
const cookieValue = async (page: Page) =>
  (await page.context().cookies(origin)).find((cookie) => cookie.name === visitorCookie)?.value;

async function command(page: Page, action: string, payload: unknown) {
  const response = page.waitForResponse(`${origin}/fixture/${action}`);
  await page.evaluate(
    ({ path, value }) => {
      const form = document.createElement("form");
      form.method = "POST";
      form.action = path;
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "payload";
      input.value = value;
      form.append(input);
      document.body.append(form);
      form.submit();
      form.remove();
    },
    { path: `/fixture/${action}`, value: JSON.stringify(payload) },
  );
  const result = await response;
  if (
    result.status() !== 204 ||
    (await result.headerValue("cache-control")) !== "private, no-store"
  ) {
    throw new Error("Fixture command failed or is cacheable");
  }
}

export type Drill = {
  browser(): Promise<Page>;
  tab(page: Page): Promise<Page>;
  consent(page: Page, choice?: Consent): Promise<void>;
  login(page: Page, account: "synthetic-a" | "synthetic-b"): Promise<void>;
  logout(page: Page): Promise<void>;
  fault(page: Page): Promise<number | undefined>;
  hasVisitor(page: Page): Promise<boolean>;
  visitorRotated(page: Page, change: () => Promise<void>): Promise<boolean>;
  identityUnavailable(): Promise<void>;
  resetWindow(): void;
  summary(): Promise<{
    affectedBrowserRequests: number;
    observedBrowserEntities: number | null;
    verifiedBrowserAccounts: number | null;
    coveredBrowserRequests: number;
    coverage: number | null;
    unknownAuthRequests: number;
  }>;
};

export const test = base.extend<{ drill: Drill }>({
  drill: async ({ browser }, run) => {
    const contexts: BrowserContext[] = [];
    const key = randomBytes(32);
    const hash = (kind: string, value: string) =>
      createHmac("sha256", key).update(`${kind}:${value}`).digest("hex").slice(0, 32);
    const facts: Fact[] = [];
    const links = new Map<string, string>();
    let available = true;

    async function newBrowser() {
      const context = await browser.newContext({ serviceWorkers: "block" });
      contexts.push(context);
      let choice = neither;
      let account: string | null = null;
      let session = randomBytes(16).toString("hex");
      const rotateSession = (withdraw: boolean) => {
        if (withdraw) links.delete(session);
        session = randomBytes(16).toString("hex");
      };
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) {
          await route.abort();
          return;
        }
        const reply = (status: number, setCookie?: string) =>
          route.fulfill({
            status,
            headers: {
              "cache-control": "private, no-store",
              "content-type": "text/html",
              ...(setCookie ? { "set-cookie": setCookie } : {}),
            },
            ...(status === 204 ? {} : { body: "<title>Synthetic traffic drill</title>" }),
          });
        const issue = () =>
          `${visitorCookie}=${randomBytes(16).toString("hex")}; ${cookieAttributes}; Max-Age=2592000`;
        const clear = `${visitorCookie}=; ${cookieAttributes}; Max-Age=0`;
        const readVisitor = async () =>
          choice.visitor
            ? (await request.headerValue("cookie"))
                ?.split("; ")
                .find((part) => part.startsWith(`${visitorCookie}=`))
                ?.slice(visitorCookie.length + 1)
            : undefined;
        const resetAssociation = async () => {
          choice = { visitor: Boolean(await readVisitor()), account: false };
          rotateSession(false);
          return choice.visitor ? issue() : clear;
        };
        const payload = () =>
          JSON.parse(
            new URLSearchParams(request.postData() ?? "").get("payload") ?? "null",
          ) as unknown;
        if (request.method() === "POST" && url.pathname === "/fixture/consent") {
          const next = payload() as Consent;
          const rotate =
            !choice.visitor ||
            (choice.account && !next.account) ||
            (next.visitor && !(await readVisitor()));
          if (rotate || !next.visitor)
            rotateSession(!next.visitor || (choice.account && !next.account));
          choice = { visitor: next.visitor, account: next.visitor && next.account };
          await reply(204, choice.visitor ? (rotate ? issue() : undefined) : clear);
        } else if (request.method() === "POST" && url.pathname === "/fixture/login") {
          const next = hash("account", payload() as string);
          const switched = account !== null && account !== next;
          account = next;
          await reply(204, switched ? await resetAssociation() : undefined);
        } else if (request.method() === "POST" && url.pathname === "/fixture/logout") {
          account = null;
          await reply(204, await resetAssociation());
        } else if (url.pathname === "/fault") {
          const raw = await readVisitor();
          const visitor = raw ? hash("visitor", raw) : null;
          const verifiedAccount = visitor && choice.account && available ? account : null;
          if (verifiedAccount) links.set(session, verifiedAccount);
          facts.push({
            visitor,
            session,
            verifiedAccount,
            canBackfill: choice.account && available && !account,
          });
          await reply(404);
        } else {
          await reply(200);
        }
      });
      const page = await context.newPage();
      await page.goto(origin);
      return page;
    }

    const drill: Drill = {
      browser: newBrowser,
      tab: async (page) => {
        const tab = await page.context().newPage();
        await tab.goto(origin);
        return tab;
      },
      consent: (page, choice = both) => command(page, "consent", choice),
      login: (page, account) => command(page, "login", account),
      logout: (page) => command(page, "logout", null),
      fault: async (page) => (await page.goto(`${origin}/fault`))?.status(),
      hasVisitor: async (page) => Boolean(await cookieValue(page)),
      visitorRotated: async (page, change) => {
        const before = await cookieValue(page);
        await change();
        const after = await cookieValue(page);
        return Boolean(before && after && before !== after);
      },
      identityUnavailable: async () => {
        available = false;
      },
      resetWindow: () => {
        facts.length = 0;
      },
      summary: async () => {
        const entities = new Set<string>();
        const verified = new Set<string>();
        let covered = 0;
        let unknown = 0;
        for (const fact of facts) {
          if (fact.verifiedAccount) verified.add(fact.verifiedAccount);
          else unknown += 1;
          if (!fact.visitor) continue;
          covered += 1;
          const linked =
            fact.verifiedAccount ?? (fact.canBackfill ? links.get(fact.session) : undefined);
          entities.add(linked ? `account:${linked}` : `visitor:${fact.visitor}`);
        }
        return {
          affectedBrowserRequests: facts.length,
          observedBrowserEntities: covered ? entities.size : null,
          verifiedBrowserAccounts: verified.size || null,
          coveredBrowserRequests: covered,
          coverage: facts.length ? covered / facts.length : null,
          unknownAuthRequests: unknown,
        };
      },
    };

    try {
      await run(drill);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
});
