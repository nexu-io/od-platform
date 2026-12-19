import type { IncomingMessage, ServerResponse } from "node:http";
import { productApiPrefix } from "@opendesignai/contracts";

const projectId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const title = "Local Motion";
const revision = "local";
const artifact = {
  kind: "motion-project",
  projectId,
  id: "33333333-3333-4333-8333-333333333333",
  title,
};
const session = {
  id: sessionId,
  title,
  mode: "motion",
  activeArtifactId: artifact.id,
  artifacts: [artifact],
  messages: [],
};
const file = "index.html";
const content = `<!doctype html><title>${title}</title>
<style>body{margin:0;background:#132834;color:#c9ffde;font:56px system-ui}main{display:grid;place-items:center;height:360px}</style>
<main id="main" data-composition-id="main" data-width="640" data-height="360" data-duration="5">
<div class="clip" id="title" data-start="0" data-duration="5" data-track-index="0">${title}</div></main>`;
const project = productApiPrefix("projects") + "/" + projectId;
const game = productApiPrefix("game");
const entry = { path: file, filename: file, content, version: '"local"', missing: false };
const template = {
  id: "local",
  title,
  subtitle: "Motion",
  description: "Local studio sample",
  author: "Local studio",
  collection: "builtin",
  kind: "builtin",
  tags: ["motion"],
  ratio: "16:9",
  duration: 5,
};
export function createStudioFixture(motionApiPrefix: string) {
  const publicReads = new Map<string, unknown>([
    [
      productApiPrefix("motion") + "/runtime-config",
      { diskless: true, multiProject: true, previewOrigin: null },
    ],
    [game + "/games", { games: [], counts: {}, total: 0, nextOffset: null }],
    [game + "/games/runtime-config", { publishMarket: "global" }],
    [game + "/games/external-feed", { games: [] }],
    [
      motionApiPrefix + "/template-catalog",
      {
        items: [template],
        total: 1,
        entryTotal: 1,
        catalogTotal: 1,
        offset: 0,
        next: null,
        catalogReady: true,
        catalogVersion: revision,
      },
    ],
    [motionApiPrefix + "/models", { models: [] }],
    [motionApiPrefix + "/models/catalog", { models: [] }],
    [motionApiPrefix + "/models/capabilities", { capabilities: [] }],
    [motionApiPrefix + "/models/status", { available: false }],
    [
      game + "/agent-runtimes",
      { runtimes: [], tokens: [], defaultRuntimeId: null, localDirectAvailable: false },
    ],
  ]);
  const privateReads = new Map<string, unknown>([
    [game + "/settings/agents", { agents: [] }],
    [game + "/super-agent/chats", { chats: [] }],
    [game + "/super-agent/resources", { resources: [] }],
    [
      motionApiPrefix + "/projects",
      {
        activeId: projectId,
        projects: [{ id: projectId, title }],
        sessions: [session],
        activeSessionId: sessionId,
      },
    ],
    [
      motionApiPrefix + "/project/status",
      { projectId, projectTitle: title, sessionId, revision, exportJob: null },
    ],
    [motionApiPrefix + "/sessions/" + sessionId, session],
    [productApiPrefix("fonts"), { fonts: [] }],
    [productApiPrefix("environment") + "/ffmpeg", { available: false, workers: [] }],
    [
      project,
      {
        id: projectId,
        name: title,
        title,
        dir: "/virtual/" + projectId,
        revision,
        entryVersion: entry.version,
        files: [file],
        compositionRevisions: { [file]: revision },
        compositions: [file],
        fonts: [],
        assetNames: {},
        assetMetadata: {},
        pendingImports: [],
      },
    ],
    [project + "/lint", { findings: [] }],
    [project + "/gsap-animations/" + file, { animations: [], path: file, version: entry.version }],
    [project + "/renders", { renders: [] }],
    [project + "/history", { entries: [], currentSeq: 0, canUndo: false, canRedo: false }],
  ]);

  return function studioFixture(req: IncomingMessage, res: ServerResponse, signedIn: boolean) {
    const url = URL.parse(req.url ?? "", "http://localhost");
    if (!url) return res.writeHead(400).end();
    const path = url.pathname;
    const json = (value: unknown, status = 200) =>
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (req.method === "GET" && publicReads.has(path)) return json(publicReads.get(path));
    if (!signedIn)
      return json({ errorCode: "auth_required", code: "UNAUTHORIZED", sessionExpired: false }, 401);
    const id = url.searchParams.get("projectId");
    if (id && id !== projectId) return res.writeHead(404).end();
    if (req.method === "GET") {
      if (privateReads.has(path)) return json(privateReads.get(path));
      if (path === project + "/file-source") {
        const source = url.searchParams.get("path");
        if (source === file) return json(entry);
        if (source && ["1", "true"].includes(url.searchParams.get("optional") ?? ""))
          return json({
            path: source,
            filename: source.split("/").at(-1),
            content: "",
            version: null,
            missing: true,
          });
      }
      if (path === project + "/preview")
        return res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(content + '<script src="/__od/shell/local-runtime.js"></script>');
      if (path === productApiPrefix("events")) return res.writeHead(204).end();
    }
    if (req.method === "POST" && path === motionApiPrefix + "/preview/open" && id === projectId)
      return json({ projectId, sessionId, artifact, revision });
    if (req.method === "PUT" && path === project + "/selection") return json({ ok: true });
    return res.writeHead(404).end();
  };
}
