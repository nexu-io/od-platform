import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { chromium, expect, request as apiRequests, type APIRequestContext } from "@playwright/test";
import {
  designMachineApiPath,
  DESIGN_MACHINE_FRAME_PREFIX,
  DESIGN_MACHINE_GAME_HEALTH,
  DESIGN_MACHINE_ORIGIN,
  designMachineRoute,
} from "../registry/design-test-machine.ts";
import { designMachineAcceptance } from "./env.ts";

async function readCredentials() {
  if (process.stdin.isTTY || process.argv.length !== 2 || designMachineAcceptance.debugging)
    throw new Error("Use a protected stdin pipe without browser debugging");
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += String(chunk);
    if (raw.length > 4096) throw new Error("Invalid acceptance input");
  }
  const value: unknown = JSON.parse(raw);
  raw = "";
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 2 ||
    !("clientId" in value) ||
    !("clientSecret" in value) ||
    typeof value.clientId !== "string" ||
    typeof value.clientSecret !== "string" ||
    !/^[!-~]{1,256}$/u.test(value.clientId) ||
    !/^[!-~]{1,256}$/u.test(value.clientSecret)
  )
    throw new Error("Invalid acceptance input");
  return { clientId: value.clientId, clientSecret: value.clientSecret };
}

type Credentials = Awaited<ReturnType<typeof readCredentials>>;
function acceptanceHeaders(credentials: Credentials, input: Record<string, string> = {}) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const name = key.toLowerCase();
    if (name !== "cookie" && name !== "authorization" && !name.startsWith("cf-access-"))
      headers[name] = value;
  }
  // Prevent implicit cookies from the isolated request context on subsequent calls.
  headers.cookie = "";
  headers["cf-access-client-id"] = credentials.clientId;
  headers["cf-access-client-secret"] = credentials.clientSecret;
  return headers;
}

function acceptanceApi(request: APIRequestContext, credentials: Credentials) {
  return async (
    path: string,
    method = "GET",
    options: Pick<
      NonNullable<Parameters<APIRequestContext["fetch"]>[1]>,
      "data" | "multipart"
    > = {},
  ) => {
    const url = new URL(path, DESIGN_MACHINE_ORIGIN);
    assert(designMachineRoute(url, method), "Outside acceptance scope");
    return request.fetch(url.href, {
      ...options,
      method,
      headers: acceptanceHeaders(credentials, {
        origin: DESIGN_MACHINE_ORIGIN,
        "sec-fetch-site": "same-origin",
      }),
      maxRedirects: 0,
      timeout: 30_000,
    });
  };
}
const projectsPath = designMachineApiPath("projects");
async function removeProject(api: ReturnType<typeof acceptanceApi>, id: string) {
  const deleted = await api(projectsPath + "/" + id, "DELETE");
  const list = await api(projectsPath);
  const data = await list.json();
  const projects = Array.isArray(data) ? data : data.projects;
  assert(
    [200, 204, 404].includes(deleted.status()) &&
      list.ok() &&
      Array.isArray(projects) &&
      !projects.some((p: { id?: string }) => p.id === id),
    "Synthetic project cleanup failed",
  );
  console.log("PASS synthetic project removed");
}

let stage = "initialization";
async function run() {
  const credentials = await readCredentials();
  const { release, output } = designMachineAcceptance;
  assert(
    release && /^[a-f0-9]{64}$/u.test(release) && output && isAbsolute(output),
    "Provide an immutable release and absolute report directory",
  );
  await mkdir(output, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch({ headless: true });
  const transport = await apiRequests.newContext();
  let project: string | undefined;
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: "en-US",
      serviceWorkers: "block",
    });
    const api = acceptanceApi(transport, credentials);
    // No socket connections or shared browser cookie jar; every network request uses the isolated HTTP transport.
    await context.routeWebSocket("**/*", (socket) => socket.close());
    // Never follow a redirect with credentials: each browser request is checked anew.
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (!designMachineRoute(new URL(request.url()), request.method())) return route.abort();
      const headers = acceptanceHeaders(credentials, await request.allHeaders());
      try {
        const body = request.postDataBuffer();
        const response = await transport.fetch(request.url(), {
          headers,
          method: request.method(),
          ...(body && { data: body }),
          maxRedirects: 0,
          timeout: 30_000,
        });
        try {
          const publicHeaders = response.headers();
          delete publicHeaders["set-cookie"];
          delete publicHeaders["set-cookie2"];
          await route.fulfill({ response, headers: publicHeaders });
        } finally {
          await response.dispose();
        }
      } catch {
        await route.abort();
      }
    });
    const page = await context.newPage();
    const paths = new Set<string>();
    let designErrors = 0;
    let checkingDesign = true;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin === DESIGN_MACHINE_ORIGIN) paths.add(url.pathname);
    });
    page.on("pageerror", () => {
      if (checkingDesign) designErrors++;
    });
    const workbench = page.frameLocator('iframe[title="OpenDesign workbench"]');
    try {
      stage = "Design shell and immutable graph";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/design", { waitUntil: "domcontentloaded" })
        )?.status(),
        200,
      );
      assert.equal(new URL(page.url()).origin, DESIGN_MACHINE_ORIGIN);
      await workbench
        .getByText("What would you like to create?", { exact: true })
        .waitFor({ timeout: 60_000 });
      assert(
        page
          .frames()
          .some((frame) =>
            frame.url().startsWith(DESIGN_MACHINE_ORIGIN + DESIGN_MACHINE_FRAME_PREFIX),
          ),
      );
      const registry = await api("/__od/registry");
      const names = (await registry.json()).products.map((p: { name: string }) => p.name);
      assert(
        registry.ok() &&
          names.includes("design") &&
          names.includes("motion") &&
          names.includes("game"),
      );
      await page.screenshot({
        path: resolve(output, "fixed-test-machine-home.png"),
        animations: "disabled",
      });
      stage = "synthetic project create and list";
      const name =
        "Synthetic fixed Test " + new Date().toISOString().slice(0, 19).replace(/[:T]/gu, "-");
      // Assign the ID before POST so cleanup can run even if the response is lost.
      project = crypto.randomUUID();
      const created = await api(projectsPath, "POST", {
        data: {
          id: project,
          name,
          skillId: null,
          designSystemId: null,
          metadata: { kind: "other", nameSource: "generated" },
        },
      });
      assert([200, 201].includes(created.status()));
      await page.getByRole("link", { name: "Projects", exact: true }).first().click();
      await page.waitForURL("**/design/projects");
      await workbench
        .locator('.design-card-name[title="' + name + '"]')
        .waitFor({ timeout: 30_000 });
      stage = "synthetic upload, deep link and CSS";
      // Multipart files are constructed from synthetic strings, never local files.
      const files = new FormData();
      files.append(
        "files",
        new Blob(
          [
            '<html><head><link href="./theme.css" rel="stylesheet"></head><body>Synthetic fixed Test preview</body></html>',
          ],
          { type: "text/html" },
        ),
        "index.html",
      );
      files.append(
        "files",
        new Blob(["body{background:#eff6e9}"], { type: "text/css" }),
        "theme.css",
      );
      const uploaded = await api(projectsPath + "/" + project + "/upload", "POST", {
        multipart: files,
      });
      assert.equal(uploaded.status(), 200);
      const deep = DESIGN_MACHINE_ORIGIN + "/design/projects/" + project + "/files/index.html";
      assert.equal((await page.goto(deep, { waitUntil: "domcontentloaded" }))?.status(), 200);
      const preview = workbench.frameLocator("iframe:visible").first();
      await preview
        .getByText("Synthetic fixed Test preview", { exact: true })
        .waitFor({ timeout: 30_000 });
      await expect(preview.locator("body")).toHaveCSS("background-color", "rgb(239, 246, 233)");
      assert.equal((await page.reload({ waitUntil: "domcontentloaded" }))?.status(), 200);
      await preview
        .getByText("Synthetic fixed Test preview", { exact: true })
        .waitFor({ timeout: 30_000 });
      await expect(preview.locator("body")).toHaveCSS("background-color", "rgb(239, 246, 233)");
      await page.screenshot({
        path: resolve(output, "fixed-test-machine-preview.png"),
        animations: "disabled",
      });
      assert(
        [...paths].some(
          (path) =>
            path.startsWith("/__od/releases/design/" + release + "/") && path.endsWith("/App.js"),
        ),
      );
      assert(
        [...paths].some(
          (path) => path.startsWith(projectsPath + "/") && path.endsWith("/theme.css"),
        ),
      );
      assert.equal(designErrors, 0);
      console.log(
        "PASS fixed Test Design mount, immutable graph, synthetic round trip, deep link and CSS",
      );
      stage = "synthetic cleanup";
      await removeProject(api, project);
      project = undefined;
      checkingDesign = false;
      stage = "Game fixture entry";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/game/app", { waitUntil: "domcontentloaded" })
        )?.status(),
        200,
      );
      await expect(page.getByTestId("game-test-fixture")).toBeVisible({ timeout: 30_000 });
      const game = await api(DESIGN_MACHINE_GAME_HEALTH);
      const gameBody = await game.json();
      assert(game.ok() && gameBody.ok === true && gameBody.fixture === true);
      console.log("PASS Game Test fixture entry and fixture health");
      stage = "Motion shell entry";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/motion/explore", {
            waitUntil: "domcontentloaded",
          })
        )?.status(),
        200,
      );
      await expect(page.locator('.od-product-root[data-od-product="motion"]').first()).toBeVisible({
        timeout: 30_000,
      });
      assert.equal(new URL(page.url()).pathname, "/motion/explore");
      console.log("PASS Motion shell entry; product authentication and APIs not exercised");
    } finally {
      if (project) {
        try {
          await removeProject(api, project);
        } catch {
          console.error("Synthetic project cleanup needs follow-up", project);
          process.exitCode = 1;
        }
      }
      await context.close();
    }
  } finally {
    credentials.clientId = "";
    credentials.clientSecret = "";
    await transport.dispose();
    await browser.close();
  }
}

try {
  await run();
} catch {
  console.error("Fixed Test machine acceptance failed at " + stage);
  process.exitCode = 1;
}
