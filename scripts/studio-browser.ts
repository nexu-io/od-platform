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
