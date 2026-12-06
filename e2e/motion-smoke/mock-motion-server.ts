import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { motionSmoke } from "../env.ts";
import { mockOrigin, motionPaths } from "./motion-api.ts";

const projectId = motionSmoke.projectId ?? motionSmoke.mockProjectId;
const projectPath = motionPaths.project(projectId);
const sessionId = "00000000-0000-4000-8000-000000000002";
const title = "Smoke composition";
const revision = "smoke-revision";
const version = "smoke-index";
const createdAt = Date.UTC(2026, 0, 1);
const dimensions = { width: 320, height: 180, duration: 1, fps: 30 };
const composition = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body><div id="main" data-composition-id="main" data-width="320" data-height="180" data-duration="1">
<div id="clip" class="clip" data-start="0" data-duration="1" data-track-index="0">Smoke export</div>
</div></body></html>`;
const mp4 = readFileSync(new URL("./smoke-export.mp4", import.meta.url));
const workspace = { id: "smoke-workspace", slug: "smoke", name: "Smoke workspace", role: "owner" };
const account = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { id: "smoke-user", displayName: "Smoke user", planTier: "free" },
  activeWorkspace: workspace,
  workspaces: [workspace],
  billing: { plan: "free" },
};
const project = { id: projectId, title, createdAt, openedAt: createdAt };
const status = {
  projectId,
  projectTitle: title,
  revision,
  exportJob: null,
  activeId: projectId,
  sessionId,
};
const opened = {
  ...status,
  ok: true,
  artifact: { id: projectId, kind: "motion-project", projectId, title },
};
const models = { provider: "opendesign", mode: "opendesign", models: [], defaults: {} };
const tree = {
  id: projectId,
  name: title,
  title,
  dir: `/virtual/${projectId}`,
  revision,
  entryVersion: version,
  compositionRevisions: { "index.html": revision },
  files: ["index.html", "hyperframes.json"],
  compositions: [],
  assetMetadata: {},
  pendingImports: [],
  ...dimensions,
};
type Job = { jobId: string; filename: string; createdAt: number; status: "rendering" | "complete" };
const jobs = new Map<string, Job>();

function json(response: ServerResponse, value: unknown, statusCode = 200) {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function event(response: ServerResponse, name: string, value: unknown) {
  response.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`);
}

const reads = new Map<string, unknown>([
  ["/healthz", { ok: true }],
  [motionPaths.runtime, { previewOrigin: null }],
  [motionPaths.account, account],
  [motionPaths.tracking, { enabled: false }],
  [motionPaths.projects, { activeId: projectId, projects: [project], sessions: [] }],
  [motionPaths.status, status],
  [motionPaths.models, models],
  [`${motionPaths.models}/catalog`, models],
  [`${motionPaths.models}/status`, { providers: [], capabilities: [], routes: {} }],
  [motionPaths.templateCatalog, { items: [], offset: 0, limit: 6, total: 0 }],
  [projectPath, tree],
  [`${projectPath}/info`, dimensions],
  [motionPaths.fonts, { fonts: [] }],
  [`${projectPath}/history`, { points: [], currentSeq: 0, canUndo: false, canRedo: false }],
  [`${projectPath}/lint`, { findings: [] }],
  [`${projectPath}/gsap-animations/index.html`, { animations: [], path: "index.html", version }],
  [motionPaths.ffmpeg, { ok: true, available: true, mode: "remote-worker" }],
]);

const server = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? "/", mockOrigin);
  const method = request.method;
  if (method === "GET" && reads.has(pathname)) {
    return json(response, reads.get(pathname));
  }

  if (
    method === "POST" &&
    (pathname === `${motionPaths.projects}/${encodeURIComponent(projectId)}/open` ||
      (pathname === motionPaths.previewOpen && searchParams.get("projectId") === projectId))
  ) {
    request.resume();
    return json(response, opened);
  }

  if (method === "GET") {
    const path =
      pathname === `${projectPath}/file-source`
        ? searchParams.get("path")
        : pathname.startsWith(`${projectPath}/files/`)
          ? pathname.slice(`${projectPath}/files/`.length)
          : null;
    if (path === "index.html" || path === "hyperframes.json") {
      return json(response, {
        path,
        filename: path,
        content: path === "index.html" ? composition : JSON.stringify({}),
        version,
      });
    }
    if (path && searchParams.get("optional") === "1") {
      return json(response, { path, content: "", version: null, missing: true });
    }
  }

  if (method === "GET" && pathname === `${projectPath}/preview`) {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return response.end(composition);
  }

  if (
    method === "GET" &&
    pathname === motionPaths.events &&
    searchParams.get("projectId") === projectId
  ) {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    return event(response, "connected", { projectId, revision, ts: createdAt });
  }

  if (method === "GET" && pathname === `${projectPath}/renders`) {
    return json(response, {
      renders: [...jobs.values()].map((job) => ({
        ...job,
        id: job.jobId,
        nativeJobId: job.jobId,
        progress: job.status === "complete" ? 100 : 0,
      })),
    });
  }

  if (method === "POST" && pathname === `${projectPath}/render`) {
    request.resume();
    const number = jobs.size + 1;
    const jobId = `smoke-render-${number}`;
    const filename = number === 1 ? "smoke-export.mp4" : `smoke-export-${number}.mp4`;
    jobs.set(jobId, { jobId, filename, createdAt, status: "rendering" });
    return json(response, { jobId, filename, createdAt });
  }

  const match = /^\/api\/render\/([^/]+)\/(progress|view|download)$/.exec(pathname);
  const job = jobs.get(match?.[1] ?? "");
  if (job && searchParams.get("projectId") === projectId) {
    const action = match?.[2];
    if (method === "GET" && action === "progress") {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      event(response, "progress", { status: "rendering", progress: 50 });
      job.status = "complete";
      event(response, "progress", {
        status: job.status,
        progress: 100,
        filename: job.filename,
        fileAvailable: true,
        durationMs: 1000,
      });
      return response.end();
    }
    if (
      job.status === "complete" &&
      ((action === "view" && (method === "HEAD" || method === "GET")) ||
        (action === "download" && method === "GET"))
    ) {
      response.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": mp4.length,
        "Content-Disposition": `${action === "view" ? "inline" : "attachment"}; filename="${job.filename}"`,
      });
      return response.end(method === "HEAD" ? undefined : mp4);
    }
  }

  if (method === "GET" || method === "HEAD")
    console.error(`[motion mock] Unhandled ${method} ${pathname}`);
  return json(response, { code: "NOT_FOUND", error: "No smoke fixture for this request" }, 404);
});

const { hostname, port } = new URL(mockOrigin);
server.listen(Number(port), hostname);
