import type { BrowserContext, Route } from "@playwright/test";
import { motionPaths } from "../motion-smoke/motion-api.ts";

const redirectCodes = new Set([301, 302, 303, 307, 308]);

const allowed = (url: URL) =>
  (url.protocol === "https:" || url.protocol === "http:") &&
  !/\/(?:logout|sign[-_]?out|callback)(?:\/|$)/i.test(decodeURIComponent(url.pathname));

function publicRedirectHeaders(route: Route) {
  const headers = route.request().headers();
  const publicHeaders = new Set(["accept", "accept-language", "origin", "range"]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => publicHeaders.has(name)));
}

async function readPublic(
  route: Route,
  url: URL,
  navigation: boolean,
  redirect: (from: URL, status: number, to: URL) => boolean,
) {
  let current = url;
  for (let count = 0; count < 10 && allowed(current); count += 1) {
    const headers = current.origin === url.origin ? undefined : publicRedirectHeaders(route);
    const response = await route.fetch({
      url: current.href,
      maxRedirects: 0,
      timeout: 12_000,
      ...(headers ? { headers } : {}),
    });
    const status = response.status();
    const { location } = response.headers();
    if (!redirectCodes.has(status) || !location) return route.fulfill({ response });

    const next = new URL(location, current);
    if (navigation) {
      if (!allowed(next) || !redirect(current, status, next)) break;
      // Client navigation gives the next document its own validated Playwright request.
      const destination = JSON.stringify(next.href).replaceAll("<", "\\u003c");
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${destination})</script>`,
      });
    }
    current = next;
  }
  return route.abort();
}

export async function configureReadOnly(
  context: BrowserContext,
  production: boolean,
  redirect: (from: URL, status: number, to: URL) => void,
  project?: { id: string; origin: string },
) {
  const followed = new Set<string>();
  if (production) await context.routeWebSocket("**/*", (route) => route.close());
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    try {
      if (
        !production &&
        project &&
        request.method() === "POST" &&
        url.origin === project.origin &&
        ((url.pathname === motionPaths.previewOpen &&
          url.searchParams.getAll("projectId").length === 1 &&
          url.searchParams.get("projectId") === project.id) ||
          url.pathname === motionPaths.previewToken(project.id))
      ) {
        const response = await route.fetch({ maxRedirects: 0, timeout: 12_000 });
        if (redirectCodes.has(response.status())) return route.abort();
        return route.fulfill({ response });
      }
      if (request.method() !== "GET" || !allowed(url)) return route.abort();
      if (!production) return route.continue();
      await readPublic(route, url, request.isNavigationRequest(), (from, status, to) => {
        if (followed.has(from.href) || followed.size >= 12) return false;
        followed.add(from.href);
        redirect(from, status, to);
        return true;
      });
    } catch {
      await route.abort().catch(() => {});
    }
  });
}
