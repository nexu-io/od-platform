import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  chromium,
  expect,
  request as apiRequests,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import {
  designMachineApiPath,
  DESIGN_MACHINE_FRAME_PREFIX,
  DESIGN_MACHINE_GAME_HEALTH,
  DESIGN_MACHINE_ORIGIN,
  designMachineRoute,
} from "../registry/design-test-machine.ts";
import { designMachineAcceptance } from "./env.ts";
import { AcceptanceDiagnostics, diagnosticPath } from "./fixed-design-machine-diagnostics.ts";
import { releaseScriptId, releaseEntry, motionReleaseBase } from "../registry/motion-delivery.ts";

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

function acceptanceApi(
  request: APIRequestContext,
  credentials: Credentials,
  diagnostics: AcceptanceDiagnostics,
) {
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
    try {
      const response = await request.fetch(url.href, {
        ...options,
        method,
        headers: acceptanceHeaders(credentials, {
          origin: DESIGN_MACHINE_ORIGIN,
          "sec-fetch-site": "same-origin",
        }),
        maxRedirects: 0,
        timeout: 30_000,
      });
      diagnostics.record(method, url.href, response.status());
      return response;
    } catch (error) {
      diagnostics.record(method, url.href, "transport-failed");
      throw error;
    }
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

async function inspectDocument(page: Page, release: string) {
  try {
    if (new URL(page.url()).origin !== DESIGN_MACHINE_ORIGIN) return;
    const deadline = AbortSignal.timeout(5_000);
    const inspection = page.evaluate(
      ({ id, entry, expected, entryPath }) => {
        const doc = document;
        const parse = (selector: string): Record<string, unknown> | null | undefined => {
          const element = doc.querySelector(selector);
          if (!element) return undefined;
          try {
            const value: unknown = JSON.parse(element.textContent ?? "");
            if (value === null) return null;
            if (typeof value === "object" && !Array.isArray(value))
              return value as Record<string, unknown>;
          } catch {
            // fail-open: invalid metadata is reported as a fixed marker state, never as a raw error.
            return undefined;
          }
        };
        const marker = doc.getElementById(id);
        const binding = parse("#" + id);
        const registry = parse("#od-public-registry");
        const map = parse('script[type="importmap"]');
        const imports = map?.imports;
        return {
          shellRegistry: Array.isArray(registry?.products),
          registryHasDesign:
            Array.isArray(registry?.products) &&
            registry.products.some(
              (product: unknown) =>
                !!product &&
                typeof product === "object" &&
                "name" in product &&
                product.name === "design",
            ),
          releaseMarker: !marker
            ? "absent"
            : binding === null
              ? "unavailable"
              : !binding || typeof binding.version !== "string"
                ? "invalid"
                : binding.version === expected
                  ? "expected"
                  : "different",
          expectedImport:
            !!imports &&
            typeof imports === "object" &&
            !Array.isArray(imports) &&
            (imports as Record<string, unknown>)[entry] === entryPath,
          workbenchFrame: !!document.querySelector('iframe[title="OpenDesign workbench"]'),
        };
      },
      {
        id: releaseScriptId("design"),
        entry: releaseEntry("design"),
        expected: release,
        entryPath: motionReleaseBase(release, "design") + "App.js",
      },
    );
    return await Promise.race([
      inspection,
      new Promise<undefined>((finish) =>
        deadline.addEventListener("abort", () => finish(undefined), { once: true }),
      ),
    ]);
  } catch {
    // fail-open: the diagnostic is best-effort; its caller records "unavailable" and fails the assertion.
    return undefined;
  }
}

async function failureScreenshot(
  page: Page,
  output: string,
  documentState: Awaited<ReturnType<typeof inspectDocument>>,
) {
  // Do not capture an Access/IdP or unknown error document. Only screenshot the verified shell.
  if (!documentState?.shellRegistry) return "skipped-untrusted-document";
  try {
    if (new URL(page.url()).origin !== DESIGN_MACHINE_ORIGIN) return "skipped-untrusted-document";
    await page.screenshot({
      path: resolve(output, "fixed-test-machine-failure.png"),
      animations: "disabled",
      timeout: 8_000,
      mask: [
        page.locator(
          'input, textarea, [data-testid*="avatar" i], [data-testid*="account" i], [data-testid*="profile" i], img[alt*="avatar" i], [aria-label*="account" i], [aria-label*="profile" i]',
        ),
        page
          .frameLocator('iframe[title="OpenDesign workbench"]')
          .locator(
            'input, textarea, [data-testid*="avatar" i], [data-testid*="account" i], img[alt*="avatar" i]',
          ),
      ].slice(0, documentState.workbenchFrame ? 2 : 1),
    });
    return "saved";
  } catch {
    // fail-open: screenshot failure is recorded explicitly and must not mask the original test failure.
    return "unavailable";
  }
}

let stage = "initialization";
let assertion = "read-input";
async function run() {
  const credentials = await readCredentials();
  const { release, output } = designMachineAcceptance;
  assertion = "validate-input";
  assert(
    release && /^[a-f0-9]{64}$/u.test(release) && output && isAbsolute(output),
    "Provide an immutable release and absolute report directory",
  );
  assertion = "prepare-report-directory";
  await mkdir(output, { recursive: true, mode: 0o700 });
  assertion = "launch-headless-browser";
  const browser = await chromium.launch({ headless: true });
  const transport = await apiRequests.newContext();
  let project: string | undefined;
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: "en-US",
      serviceWorkers: "block",
    });
    const diagnostics = new AcceptanceDiagnostics();
    const api = acceptanceApi(transport, credentials, diagnostics);
    // No socket connections or shared browser cookie jar; every network request uses the isolated HTTP transport.
    await context.routeWebSocket("**/*", (socket) => socket.close());
    // Never follow a redirect with credentials: each browser request is checked anew.
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (!designMachineRoute(new URL(request.url()), request.method())) {
        diagnostics.record(request.method(), request.url(), "scope-blocked");
        return route.abort();
      }
      let fetched = false;
      try {
        const headers = acceptanceHeaders(credentials, await request.allHeaders());
        const body = request.postDataBuffer();
        const response = await transport.fetch(request.url(), {
          headers,
          method: request.method(),
          ...(body && { data: body }),
          maxRedirects: 0,
          timeout: 30_000,
        });
        fetched = true;
        diagnostics.record(request.method(), request.url(), response.status());
        try {
          const publicHeaders = response.headers();
          delete publicHeaders["set-cookie"];
          delete publicHeaders["set-cookie2"];
          try {
            await route.fulfill({ response, headers: publicHeaders });
          } catch (error) {
            diagnostics.record(request.method(), request.url(), "fulfill-failed");
            throw error;
          }
        } finally {
          await response.dispose();
        }
      } catch {
        if (!fetched) diagnostics.record(request.method(), request.url(), "transport-failed");
        await route.abort().catch(() => {});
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
    page.on("console", (message) => {
      if (message.type() === "error") diagnostics.consoleError(message.text());
    });
    const workbench = page.frameLocator('iframe[title="OpenDesign workbench"]');
    let initialDocument: Awaited<ReturnType<typeof inspectDocument>>;
    try {
      stage = "Design shell and immutable graph";
      assertion = "design-document-http-200";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/design", { waitUntil: "domcontentloaded" })
        )?.status(),
        200,
      );
      assertion = "design-document-origin";
      assert.equal(new URL(page.url()).origin, DESIGN_MACHINE_ORIGIN);
      initialDocument = await inspectDocument(page, release);
      assertion = "design-release-marker";
      assert.equal(initialDocument?.releaseMarker, "expected");
      assertion = "design-import-map";
      assert.equal(initialDocument?.expectedImport, true);
      assertion = "workbench-home-heading";
      await workbench
        .getByText("What would you like to create?", { exact: true })
        .waitFor({ timeout: 60_000 });
      assertion = "immutable-frame-url";
      assert(
        page
          .frames()
          .some((frame) =>
            frame.url().startsWith(DESIGN_MACHINE_ORIGIN + DESIGN_MACHINE_FRAME_PREFIX),
          ),
      );
      assertion = "public-registry-http-200";
      const registry = await api("/__od/registry");
      assert(registry.ok());
      assertion = "public-registry-products";
      const names = (await registry.json()).products.map((p: { name: string }) => p.name);
      assert(
        registry.ok() &&
          names.includes("design") &&
          names.includes("motion") &&
          names.includes("game"),
      );
      assertion = "home-screenshot";
      await page.screenshot({
        path: resolve(output, "fixed-test-machine-home.png"),
        animations: "disabled",
      });
      stage = "synthetic project create and list";
      assertion = "synthetic-project-create";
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
      assertion = "synthetic-project-navigation";
      await page.getByRole("link", { name: "Projects", exact: true }).first().click();
      await page.waitForURL("**/design/projects");
      assertion = "synthetic-project-list";
      await workbench
        .locator('.design-card-name[title="' + name + '"]')
        .waitFor({ timeout: 30_000 });
      stage = "synthetic upload, deep link and CSS";
      assertion = "synthetic-upload-http-200";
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
      assertion = "deep-link-http-200";
      const deep = DESIGN_MACHINE_ORIGIN + "/design/projects/" + project + "/files/index.html";
      assert.equal((await page.goto(deep, { waitUntil: "domcontentloaded" }))?.status(), 200);
      assertion = "deep-link-preview-content";
      const preview = workbench.frameLocator("iframe:visible").first();
      await preview
        .getByText("Synthetic fixed Test preview", { exact: true })
        .waitFor({ timeout: 30_000 });
      assertion = "deep-link-preview-css";
      await expect(preview.locator("body")).toHaveCSS("background-color", "rgb(239, 246, 233)");
      assertion = "reload-http-200";
      assert.equal((await page.reload({ waitUntil: "domcontentloaded" }))?.status(), 200);
      assertion = "reload-preview-content";
      await preview
        .getByText("Synthetic fixed Test preview", { exact: true })
        .waitFor({ timeout: 30_000 });
      assertion = "reload-preview-css";
      await expect(preview.locator("body")).toHaveCSS("background-color", "rgb(239, 246, 233)");
      assertion = "preview-screenshot";
      await page.screenshot({
        path: resolve(output, "fixed-test-machine-preview.png"),
        animations: "disabled",
      });
      assertion = "expected-immutable-entry-request";
      assert(
        [...paths].some(
          (path) =>
            path.startsWith("/__od/releases/design/" + release + "/") && path.endsWith("/App.js"),
        ),
      );
      assertion = "synthetic-preview-css-request";
      assert(
        [...paths].some(
          (path) => path.startsWith(projectsPath + "/") && path.endsWith("/theme.css"),
        ),
      );
      assertion = "design-page-errors";
      assert.equal(designErrors, 0);
      console.log(
        "PASS fixed Test Design mount, immutable graph, synthetic round trip, deep link and CSS",
      );
      stage = "synthetic cleanup";
      assertion = "synthetic-project-delete-and-list";
      await removeProject(api, project);
      project = undefined;
      checkingDesign = false;
      stage = "Game fixture entry";
      assertion = "game-document-http-200";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/studios/game", {
            waitUntil: "domcontentloaded",
          })
        )?.status(),
        200,
      );
      assertion = "game-fixture-visible";
      await expect(page.getByTestId("game-test-fixture")).toBeVisible({ timeout: 30_000 });
      assertion = "game-fixture-health";
      const game = await api(DESIGN_MACHINE_GAME_HEALTH);
      const gameBody = await game.json();
      assert(game.ok() && gameBody.ok === true && gameBody.fixture === true);
      console.log("PASS Game Test fixture entry and fixture health");
      stage = "Motion shell entry";
      assertion = "motion-document-http-200";
      assert.equal(
        (
          await page.goto(DESIGN_MACHINE_ORIGIN + "/motion/explore", {
            waitUntil: "domcontentloaded",
          })
        )?.status(),
        200,
      );
      assertion = "motion-shell-root-visible";
      await expect(page.locator('.od-product-root[data-od-product="motion"]').first()).toBeVisible({
        timeout: 30_000,
      });
      assertion = "motion-entry-path";
      assert.equal(new URL(page.url()).pathname, "/motion/explore");
      console.log("PASS Motion shell entry; product authentication and APIs not exercised");
    } catch (error) {
      const documentState = await inspectDocument(page, release);
      const screenshot = await failureScreenshot(page, output, documentState);
      console.error(
        JSON.stringify({
          event: "fixed_design_machine_failure",
          stage,
          assertion,
          path: diagnosticPath(page.url(), "GET"),
          initialDocument: initialDocument ?? "unavailable",
          document: documentState ?? "unavailable",
          designErrors,
          screenshot,
          http: diagnostics,
        }),
      );
      throw error;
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
  console.error("Fixed Test machine acceptance failed at " + stage + " (" + assertion + ")");
  process.exitCode = 1;
}
