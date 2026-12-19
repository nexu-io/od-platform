import { productionOrigin } from "../registry/production-site.ts";
import { studioMotion } from "../registry/studio.ts";
import { createServer } from "node:http";
import { join } from "node:path";
import { cp } from "node:fs/promises";
import { tempDirectory } from "./lib/temp-directory.ts";
import { deliveryFixture } from "./lib/production-delivery-fixture.ts";
import { readProductionSite, readPort } from "../apps/gateway/src/env.ts";
import { productionRequestListener } from "../apps/gateway/src/production-site.ts";
import studioMenu from "../registry/studio-sidebar.json" with { type: "json" };

const module = `export function mount(element, context) {
 const title = document.createElement("h1");
 title.textContent = context.basePath.split("/").pop() + " · local fixture";
 const route = document.createElement("pre");
 const refresh = () => route.textContent = location.pathname + location.search + location.hash;
 if (element.dataset.odSiteSidebar === "true") {
   const link = document.createElement("a");
   link.textContent = "Editor";
   link.href = context.basePath + "/editor";
   link.onclick = event => {
     event.preventDefault();
     history.pushState(null, "", link.href);
     refresh();
   };
   element.append(link);
 }
 element.dataset.service = context.apiPrefix ?? context.env.serviceBase;
 element.style.padding = "3rem";
 element.append(title, route);
 if (context.basePath === "${studioMotion.mountBase}") {
   const poster = document.createElement("img");
   poster.alt = "Studio template";
   poster.src = context.env.serviceBase + "/api/templates/sample/poster";
   element.append(poster);
 }
 refresh();
 window.addEventListener("popstate",refresh);
 return {unmount(){window.removeEventListener("popstate",refresh)}};
}`;
const temp = tempDirectory("studio-browser-");
const { mounted } = await deliveryFixture(temp.path, undefined, module);
for (const file of ["index.html", "assets"])
  await cp(join("apps/shell/dist", file), join(temp.path, file), { recursive: true });
const workspace = { id: "one", name: "Local", role: "owner", externalWorkspaceId: "local" };
mounted.fetch = async (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/explore")
    return new Response(
      '<head><meta name="cloud-features" content="gameStudio,designStudio"></head>',
      { headers: { "content-type": "text/html" } },
    );
  if (url.pathname === "/api/templates/sample/poster")
    return new Response(
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="blue"/></svg>',
      {
        headers: { "content-type": "image/svg+xml" },
      },
    );
  if (url.pathname.endsWith("/preview/open"))
    return Response.json({ ok: true, projectId: url.searchParams.get("projectId") });
  if (url.pathname === "/auth/me" || url.pathname.endsWith("/account/summary"))
    return Response.json({
      authenticated: true,
      authMode: "oidc",
      authMethod: "session_cookie",
      user: { id: "demo", appUserId: "local", displayName: "Local" },
      activeWorkspaceId: workspace.id,
      activeWorkspace: workspace,
      workspaces: [workspace],
    });
  if (url.pathname === "/cloud-api/super-agent/chats")
    return Response.json({
      conversations: [
        { id: "demo-task", title: "Studio draft", updatedAt: 2, pinned: true },
        { id: "recent", title: "Latest sketch", updatedAt: 3 },
        { id: "internal", title: studioMenu.silentPublishTitle + "hidden", updatedAt: 4 },
      ],
      externalTasks: [{ studio: "game", projectId: "demo-game", title: "Playable", updatedAt: 3 }],
    });
  return Response.json({});
};
const site = readProductionSite();
if (!site?.studio) throw new Error("Expected a local studio fixture");
const dispatch = productionRequestListener(mounted, site);
const server = createServer((req, res) => {
  if (req.url === "/healthz") return res.end("ok");
  if (req.url === "/auth/draft-carry") {
    req.headers.host = new URL(productionOrigin).host;
    req.headers["x-forwarded-for"] = "192.0.2.5";
    return dispatch(req, res);
  }
  req.headers.host = site.studio!.host;
  req.headers["x-original-uri"] = req.url;
  req.headers["x-forwarded-for"] = "192.0.2.5";
  req.headers["x-forwarded-host"] = "open-design.ai";
  req.headers["x-forwarded-proto"] = "https";
  return dispatch(req, res);
});
server.listen(readPort(), "127.0.0.1");
process.once("exit", temp.remove);
process.once("SIGTERM", () => server.close(() => process.exit(0)));
