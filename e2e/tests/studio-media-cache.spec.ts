import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import {
  proxyRanges,
  readHttpTimeouts,
  type readProductionSite,
} from "../../apps/gateway/src/env.ts";
import { gameFullSite } from "../../apps/gateway/src/game-full-site.ts";
import { GatewayMetrics } from "../../apps/gateway/src/gateway-metrics.ts";
import { siteMount } from "../../apps/gateway/src/production-route.ts";
import { productionRequestListener } from "../../apps/gateway/src/production-site.ts";
import { sameSiteRouter } from "../../apps/gateway/src/studio-passthrough.ts";

// 1x1 transparent PNG so Chromium decodes a genuine image element (naturalWidth === 1).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const FILE_PATH =
  "/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/file";
const THUMB_PATH =
  "/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/thumbnail";
const STUDIO_SITE = {
  origin: "https://studio-origin.open-design.ai",
  publicOrigin: "https://open-design.ai",
  proxyChain: "127.0.0.1/32;172.64.0.0/13,2a06:98c0::/29",
};
const VISITOR = "198.51.100.24";
const notDraining = () => false;

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing server address");
  return new URL(`http://127.0.0.1:${address.port}`);
}

function signStudio(key: Buffer, target: string, method: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const payload = [
    "v2",
    timestamp,
    nonce,
    method,
    STUDIO_SITE.publicOrigin,
    STUDIO_SITE.origin,
    target,
    VISITOR,
  ].join("\n");
  const mac = createHmac("sha256", key).update(payload).digest("hex");
  return {
    host: new URL(STUDIO_SITE.origin).host,
    "x-forwarded-host": new URL(STUDIO_SITE.publicOrigin).host,
    "x-forwarded-proto": "https",
    "x-forwarded-for": `${VISITOR}, 172.64.32.10`,
    "cf-connecting-ip": VISITOR,
    "x-original-uri": target,
    "x-od-studio-hop": "1",
    "x-od-studio-client-ip": VISITOR,
    "x-od-studio-signature": `v2.${timestamp}.${nonce}.${mac}`,
  };
}

async function startStudioMediaStack() {
  const key = randomBytes(32);
  let signedIn = true;
  const mediaLog: Array<{
    path: string;
    dest: string | undefined;
    ifNoneMatch: string | undefined;
    status: number;
  }> = [];

  const upstream = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/studio/gallery") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(
        `<!doctype html><html><body><img id="preview" src="${FILE_PATH}"><iframe id="frame" src="${THUMB_PATH}"></iframe><form method="POST" action="/studio/auth/logout"><button id="logout" type="submit">Sign out</button></form></body></html>`,
      );
      return;
    }
    if (url === "/studio/other") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(
        '<!doctype html><html><body><main id="other">Other page</main><form method="POST" action="/studio/auth/logout"><button id="logout" type="submit">Sign out</button></form><form method="POST" action="/studio/auth/logout?noClear=1"><button id="logout-no-clear" type="submit">Sign out without Clear-Site-Data</button></form></body></html>',
      );
      return;
    }
    if (
      (url === "/studio/auth/logout" || url === "/studio/auth/logout?noClear=1") &&
      req.method === "POST"
    ) {
      signedIn = false;
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...(url.includes("noClear=1") ? {} : { "clear-site-data": '"cache"' }),
        "set-cookie": "om_session=; Max-Age=0; Path=/",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === FILE_PATH || url === THUMB_PATH) {
      const cookie = req.headers.cookie ?? "";
      const dest = req.headers["sec-fetch-dest"]?.toString();
      const ifNoneMatch = req.headers["if-none-match"]?.toString();
      if (!signedIn || !cookie.includes("om_session=valid")) {
        mediaLog.push({ path: url, dest, ifNoneMatch, status: 401 });
        res.writeHead(401, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "private, no-store",
        });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (ifNoneMatch === '"png-v1"') {
        mediaLog.push({ path: url, dest, ifNoneMatch, status: 304 });
        res.writeHead(304, {
          etag: '"png-v1"',
          "cache-control": "private, no-cache",
          vary: "Cookie, Authorization",
        });
        res.end();
        return;
      }
      mediaLog.push({ path: url, dest, ifNoneMatch, status: 200 });
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(PNG_1X1.length),
        etag: '"png-v1"',
        "cache-control": "private, no-cache",
        vary: "Cookie, Authorization",
      });
      res.end(PNG_1X1);
      return;
    }
    res.writeHead(404, { "cache-control": "no-store" }).end("not found");
  });
  const upstreamUrl = await listen(upstream);

  const studio = sameSiteRouter({
    OD_DEPLOYMENT_ENV: "prod",
    OD_STUDIO_SAME_SITE_ENABLED: "1",
    OD_STUDIO_SITE: JSON.stringify(STUDIO_SITE),
    OD_PROD_PROXY_CHAIN: STUDIO_SITE.proxyChain,
    OD_PROD_FULL_SITE: "1",
    OD_PROD_GAME_MOUNT: "0",
    OD_PROD_MOTION_MOUNT: "0",
    OD_ACCOUNT_ROLLOUT: "0",
    OD_STUDIO_SAME_SITE_SIGNING_KEY: key.toString("hex"),
  });
  const production: NonNullable<ReturnType<typeof readProductionSite>> = {
    studio,
    motion: false,
    game: false,
    forward: true,
    trusted: STUDIO_SITE.proxyChain
      .split(";")
      .map((ranges) => proxyRanges("OD_PROD_PROXY_CHAIN", ranges)),
  };

  const mount = siteMount(production);
  const metrics = new GatewayMetrics();
  const site = gameFullSite({ production, upstream: upstreamUrl, mount }, notDraining, metrics);
  const dispatch = productionRequestListener(
    { deployment: "prod", registry: { products: [] }, isDraining: notDraining },
    production,
    false,
  );
  const gateway = createServer(readHttpTimeouts(), (req, res) => {
    if (!site.handle(req, res)) return dispatch(req, res);
  });
  const gatewayUrl = await listen(gateway);

  // Minimal signing edge proxy standing in for od-landing-router so Chromium talks to localhost over real HTTP.
  const edge = createServer((req, res) => {
    const target = req.url ?? "/";
    const method = req.method ?? "GET";
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined && k !== "host" && k !== "connection") headers[k] = v;
    }
    Object.assign(headers, signStudio(key, target, method));
    const proxyReq = httpRequest(gatewayUrl, { path: target, method, headers }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    });
    req.pipe(proxyReq);
  });
  const edgeUrl = await listen(edge);

  return {
    origin: edgeUrl.origin,
    mediaLog,
    async close() {
      edge.closeAllConnections();
      edge.close();
      site.close();
      gateway.closeAllConnections();
      gateway.close();
      upstream.closeAllConnections();
      upstream.close();
    },
  };
}

test("sign-out followed by Back does not reveal a directly opened private media image", async ({
  context,
  page,
}) => {
  const stack = await startStudioMediaStack();
  try {
    await context.addCookies([{ name: "om_session", value: "valid", url: stack.origin }]);

    // 1. Open the private image directly as a document navigation.
    const opened = await page.goto(stack.origin + FILE_PATH);
    expect(opened?.status()).toBe(200);
    expect(opened?.headers()["cache-control"]).toBe("no-store");
    await expect
      .poll(() => page.evaluate(() => document.querySelector("img")?.naturalWidth ?? 0))
      .toBe(1);
    expect(stack.mediaLog.at(-1)).toMatchObject({ path: FILE_PATH, dest: "document", status: 200 });

    // 2. Navigate away in the same tab.
    await page.goto(stack.origin + "/studio/other");
    await expect(page.locator("#other")).toBeVisible();

    // 3. Sign out in a second tab without Clear-Site-Data so Back protection relies strictly on no-store for document navigation.
    const secondTab = await context.newPage();
    await secondTab.goto(stack.origin + "/studio/other");
    const logoutPromise = secondTab.waitForResponse(
      (res) => res.url() === stack.origin + "/studio/auth/logout?noClear=1",
    );
    await secondTab.click("#logout-no-clear");
    expect((await logoutPromise).status()).toBe(200);
    await secondTab.close();

    // 4. Press Back in the first tab: must re-request from server (no bfcache) and be rejected.
    const requestsBeforeBack = stack.mediaLog.length;
    const backResponse = await page.goBack();
    expect(backResponse?.status()).toBe(401);
    expect(stack.mediaLog.length).toBeGreaterThan(requestsBeforeBack);
    expect(stack.mediaLog.at(-1)).toMatchObject({ path: FILE_PATH, dest: "document", status: 401 });
    expect(await page.evaluate(() => document.querySelector("img")?.naturalWidth ?? 0)).toBe(0);
  } finally {
    await stack.close();
  }
});

test("embedded private media revalidates via ETag/304 while signed in, iframes stay no-store, and sign-out clears cache", async ({
  context,
  page,
}) => {
  const stack = await startStudioMediaStack();
  try {
    await context.addCookies([{ name: "om_session", value: "valid", url: stack.origin }]);

    const imgResponsePromise = page.waitForResponse(
      (res) => res.url() === stack.origin + FILE_PATH,
    );
    const frameResponsePromise = page.waitForResponse(
      (res) => res.url() === stack.origin + THUMB_PATH,
    );
    await page.goto(stack.origin + "/studio/gallery");
    const [imgResponse, frameResponse] = await Promise.all([
      imgResponsePromise,
      frameResponsePromise,
    ]);

    expect(imgResponse.status()).toBe(200);
    expect(imgResponse.headers()["cache-control"]).toBe("private, no-cache");
    expect(imgResponse.headers()["cdn-cache-control"]).toBe("no-store");
    expect(imgResponse.headers()["vary"]).toContain("Sec-Fetch-Dest");
    expect(frameResponse.status()).toBe(200);
    expect(frameResponse.headers()["cache-control"]).toBe("no-store");
    await expect
      .poll(() =>
        page.evaluate(
          () => (document.getElementById("preview") as HTMLImageElement | null)?.naturalWidth ?? 0,
        ),
      )
      .toBe(1);

    // Reload while signed in: Chromium revalidates the embedded <img> with If-None-Match -> 304.
    const countBeforeReload = stack.mediaLog.length;
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(
          () => (document.getElementById("preview") as HTMLImageElement | null)?.naturalWidth ?? 0,
        ),
      )
      .toBe(1);
    const reloadEntries = stack.mediaLog.slice(countBeforeReload);
    expect(reloadEntries).toContainEqual({
      path: FILE_PATH,
      dest: "image",
      ifNoneMatch: '"png-v1"',
      status: 304,
    });

    // Sign out (Clear-Site-Data: "cache") in a second tab and reload: embedded image must be rejected with 401.
    const secondTab = await context.newPage();
    await secondTab.goto(stack.origin + "/studio/other");
    const logoutPromise = secondTab.waitForResponse(
      (res) => res.url() === stack.origin + "/studio/auth/logout",
    );
    await secondTab.click("#logout");
    const logoutResponse = await logoutPromise;
    expect(logoutResponse.status()).toBe(200);
    expect((await logoutResponse.allHeaders())["clear-site-data"]).toBe('"cache"');
    await secondTab.close();

    const afterLogoutResponse = page.waitForResponse(
      (res) => res.url() === stack.origin + FILE_PATH,
    );
    await page.reload();
    expect((await afterLogoutResponse).status()).toBe(401);
    expect(
      await page.evaluate(
        () => (document.getElementById("preview") as HTMLImageElement | null)?.naturalWidth ?? 0,
      ),
    ).toBe(0);
  } finally {
    await stack.close();
  }
});
