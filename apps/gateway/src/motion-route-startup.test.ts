import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { STARTUP_ASSET } from "../../../registry/document-startup.ts";
import {
  MOTION_ROUTE_BUDGET,
  type MotionRouteStartup,
} from "../../../registry/motion-route-startup.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";

const registry = {
  home: "/motion/explore",
  products: [{ name: "motion", serviceUrl: "http://fixture.invalid" }],
  services: { product: "/product-service" },
};

function fixture(root: string, revision: string) {
  const shellEntry = `/assets/index-${revision}.js`;
  const mount = `/assets/App-${revision}.js`;
  const explore = `/assets/Explore-${revision}.js`;
  const shared = `/assets/shared-${revision}.js`;
  const mountShared = `/assets/mount-shared-${revision}.js`;
  const css = `/assets/Explore-${revision}.css`;
  const mountCss = `/assets/mount-${revision}.css`;
  const assets = [mount, explore, shared, css, mountShared, mountCss].map((path, index) => ({
    path,
    bytes: 7,
    gzipBytes: 20,
    depth: index < 2 ? 0 : 1,
    routeOnly: index === 1 || index === 2 || index === 3,
  }));
  const graph: MotionRouteStartup = {
    schema: 1,
    shellEntry,
    mount,
    mountPreload: mount,
    explore,
    explorePreload: explore,
    assets,
  };
  mkdirSync(join(root, "assets"), { recursive: true });
  for (const path of [shellEntry, ...assets.map((asset) => asset.path)]) {
    writeFileSync(join(root, path), revision.slice(0, 7));
  }
  writeFileSync(
    join(root, "index.html"),
    `<html><head><script type="module" src="${shellEntry}"></script></head><body><div id="root"></div></body></html>`,
  );
  const startup = (route?: MotionRouteStartup) =>
    writeFileSync(
      join(root, STARTUP_ASSET),
      JSON.stringify({ motion: { preload: [mount], needsProductService: true, explore: route } }),
    );
  startup(graph);
  return { graph, startup, css, shared, mountShared, mountCss };
}

it("preloads only the matching Explore graph for the current composed release", async () => {
  using dir = tempDirectory("motion-route-");
  const { graph, css, shared, mountShared, mountCss } = fixture(dir.path, "AAAAAAAA");
  const gateway = createGateway({ registry, shellDir: dir.path, releaseId: "release-a" });
  for (const path of ["/", "/motion/explore", "/motion/explore/video?lang=ja", "/explore"]) {
    const response = await gateway.request(path, { headers: { "Accept-Language": "ja" } });
    const html = await response.text();
    expect(html).toContain(
      `<link rel="modulepreload" href="${graph.explore}" crossorigin fetchpriority="low">`,
    );
    expect(html).toContain(
      `<link rel="modulepreload" href="${shared}" crossorigin fetchpriority="low">`,
    );
    expect(html).not.toContain(mountShared);
    expect(html).not.toContain(mountCss);
    expect(html).toContain(
      `<link rel="preload" as="style" href="${css}" crossorigin fetchpriority="low">`,
    );
    expect(html).not.toContain(`rel="stylesheet" href="${css}"`);
    expect(html).not.toContain(`src="${graph.explore}"`);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("x-od-release")).toBe("release-a");
  }
  for (const path of [
    "/settings",
    "/settings/account",
    "/?page=settings",
    "/motion",
    "/motion/editor/p1",
    "/motion/mcp-setup",
    "/motion/Explore",
    "/motion/explore/a/b",
    "/motion/explore?project=p1",
    "/motion/explore?templates=1",
    "/wrong-route",
  ]) {
    const html = await (await gateway.request(path)).text();
    expect(html).not.toContain(graph.explore);
    expect(html).not.toContain(css);
  }
  const unavailable = createGateway({
    registry: { ...registry, services: {} },
    shellDir: dir.path,
  });
  expect(await (await unavailable.request("/motion/explore")).text()).not.toContain(graph.explore);
});

it("fails open for count, byte, depth, version, missing and malformed graph data", async () => {
  using dir = tempDirectory("motion-route-budget-");
  const { graph, startup } = fixture(dir.path, "AAAAAAAA");
  const gateway = createGateway({ registry, shellDir: dir.path });
  const noHints = async (route: MotionRouteStartup) => {
    startup(route);
    expect(await (await gateway.request("/")).text()).not.toContain(graph.explore);
  };
  await noHints({
    ...graph,
    assets: Array.from({ length: MOTION_ROUTE_BUDGET.requests + 1 }, (_, i) => ({
      path: `/assets/extra${i}-AAAAAAAA.js`,
      bytes: 1,
      gzipBytes: 1,
      depth: 1,
      routeOnly: true,
    })),
  });
  await noHints({
    ...graph,
    assets: graph.assets.map((asset) => ({ ...asset, bytes: MOTION_ROUTE_BUDGET.bytes })),
  });
  await noHints({
    ...graph,
    assets: graph.assets.map((asset) => ({ ...asset, gzipBytes: MOTION_ROUTE_BUDGET.gzipBytes })),
  });
  await noHints({
    ...graph,
    assets: graph.assets.map((asset) => ({ ...asset, depth: MOTION_ROUTE_BUDGET.depth + 1 })),
  });
  await noHints({ ...graph, shellEntry: "/assets/index-BBBBBBBB.js" });
  await noHints({ ...graph, explorePreload: "/assets/other-BBBBBBBB.js" });
  await noHints({ ...graph, mountPreload: "/assets/other-BBBBBBBB.js" });
  await noHints({
    ...graph,
    assets: [
      ...graph.assets,
      { path: "/assets/../x-AAAAAAAA.js", bytes: 1, gzipBytes: 1, depth: 1, routeOnly: true },
    ],
  });
  rmSync(join(dir.path, graph.explore));
  await noHints(graph);
});

it("uses the current route graph on reload, upgrade and rollback while serving old hinted assets", async () => {
  using old = tempDirectory("motion-route-old-");
  using next = tempDirectory("motion-route-next-");
  const a = fixture(old.path, "AAAAAAAA");
  const b = fixture(next.path, "BBBBBBBB");
  const archive = new Map(a.graph.assets.map(({ path }) => [path, "AAAAAAA"]));
  for (const { path } of b.graph.assets) archive.set(path, "BBBBBBB");
  const open = (root: string, releaseId: string) =>
    createGateway({
      registry,
      shellDir: root,
      releaseId,
      assetArchive: async (_request, path) =>
        archive.has(path)
          ? new Response(archive.get(path), {
              headers: { "Cache-Control": "public, max-age=31536000, immutable" },
            })
          : new Response(null, { status: 404 }),
    });
  const gatewayA = open(old.path, "release-a");
  const gatewayB = open(next.path, "release-b");
  const first = await (await gatewayA.request("/")).text();
  expect(first).toContain(a.graph.explore);
  expect(await (await gatewayB.request("/motion/explore")).text()).toContain(b.graph.explore);
  for (const { path } of a.graph.assets) {
    const retained = await gatewayB.request(path);
    expect(retained.status).toBe(200);
    expect(await retained.text()).toBe("AAAAAAA");
  }
  b.startup(a.graph);
  expect(await (await gatewayB.request("/")).text()).not.toContain(a.graph.explore);
  b.startup(b.graph);
  expect(await (await gatewayA.request("/motion/explore")).text()).toContain(a.graph.explore);
  for (const { path } of b.graph.assets) {
    const retained = await gatewayA.request(path);
    expect(retained.status).toBe(200);
    expect(await retained.text()).toBe("BBBBBBB");
  }
});
