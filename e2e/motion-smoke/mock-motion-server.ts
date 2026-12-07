import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { motionSmoke } from "../env.ts";
import { mockOrigin, motionPaths } from "./motion-api.ts";

const mp4 = readFileSync(new URL("./smoke-export.mp4", import.meta.url));
const entry = "index.html";
const config = "hyperframes.json";
const asset = "assets/smoke.svg";
const scene = "compositions/smoke-scene.html";
const assetSource =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="blue"/></svg>';
const sceneSource =
  '<div id="smoke-scene" data-composition-id="smoke-scene" data-width="320" data-height="180" data-duration="2"><div class="clip" data-start="0" data-duration="2" data-track-index="0">Smoke scene</div></div>';

type FileEdit = {
  path: string;
  baseVersion: string | null | { after: string };
  content?: string;
  patch?: [offset: number, remove: number, insert: string][];
};
type Job = { jobId: string; filename: string; createdAt: number; status: "rendering" | "complete" };
type FileChange = { path: string; status: "added" | "modified" | "deleted" };
type EditReceipt = {
  id: string;
  versions: Record<string, string>;
  changedPaths: string[];
  versionId: string;
  revision: string;
  writeToken: string;
  parentVersionId: string;
  parentRevision: string;
  historySeq: number;
  coalesced: boolean;
};

function applyPatch(content: string, patch: NonNullable<FileEdit["patch"]>) {
  const source = Buffer.from(content);
  const parts: Buffer[] = [];
  let cursor = 0;
  for (const [offset, remove, insert] of patch) {
    parts.push(source.subarray(cursor, offset), Buffer.from(insert));
    cursor = offset + remove;
  }
  return Buffer.concat([...parts, source.subarray(cursor)]).toString();
}

function previewDocument(content: string, base: string) {
  const timer = `<script>
const composition = document.querySelector("[data-composition-id]");
const duration = Number(composition.dataset.duration);
let position = 0;
let start = null;
const time = () => start === null ? position : Math.min(duration, position + (performance.now() - start) / 1000);
window.__timelines = {
  [composition.dataset.compositionId]: {
    duration: () => duration,
    time,
    seek(value) {
      position = value;
      if (start !== null) start = performance.now();
    },
    play() { start ??= performance.now(); },
    pause() { position = time(); start = null; },
  },
};
window.__playerReady = true;
window.__renderReady = true;
</script>`;
  return content
    .replace("<head>", `<head><base href="${base}">`)
    .replace("</body>", `${timer}</body>`);
}

function sha256(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

function fileVersion(content: string) {
  return `"sha256:${sha256(content)}"`;
}

function fileChanges(before: Map<string, string>, after: Map<string, string>) {
  const changes: FileChange[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(path) === after.get(path)) continue;
    const status = !before.has(path) ? "added" : after.has(path) ? "modified" : "deleted";
    changes.push({ path, status });
  }
  return changes;
}

function snapshot(
  files: Map<string, string>,
  seq: number,
  label: string,
  endedAt: number,
  previous = new Map<string, string>(),
) {
  const versionId = randomUUID();
  const sources = [...files]
    .map(([path, content]) => ({ path, size: Buffer.byteLength(content), hash: sha256(content) }))
    .toSorted((a, b) => a.path.localeCompare(b.path));
  const timestamp = new Date(endedAt).toISOString();
  return {
    files: new Map(files),
    endedAt,
    entry: {
      id: randomUUID(),
      seq,
      point: versionId,
      versionId,
      versionNumber: seq + 1,
      revision: sha256(JSON.stringify(sources)),
      label,
      summary: label,
      who: { kind: "person", name: "Smoke user" },
      startedAt: timestamp,
      endedAt: timestamp,
      pinned: false,
      windowId: null,
      files: fileChanges(previous, files),
    },
  };
}

function historyPoint(step: ReturnType<typeof snapshot>, target: ReturnType<typeof snapshot>) {
  const { id, seq, point, versionId, label, files } = step.entry;
  return {
    id,
    seq,
    point,
    versionId,
    label,
    endedAt: step.endedAt,
    paths: files.map(({ path }) => path),
    targetVersionId: target.entry.versionId,
    targetRevision: target.entry.revision,
  };
}

async function requestBody(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const chunk of request) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts).toString();
}

function json(response: ServerResponse, value: unknown, statusCode = 200) {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function event(response: ServerResponse, name: string, value: unknown) {
  response.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`);
}

export function createMotionMock(projectId: string, editor = false) {
  const projectPath = motionPaths.project(projectId);
  const stepPath = `${projectPath}/history/step`;
  const guardedStepPath = `${stepPath}-guarded`;
  const sessionId = "00000000-0000-4000-8000-000000000002";
  const title = "Smoke composition";
  const version = "smoke-index";
  const createdAt = Date.UTC(2026, 0, 1);
  const dimensions = { width: 320, height: 180, duration: editor ? 12 : 1, fps: 30 };
  const clip = editor
    ? `<div id="clip" class="clip" data-start="0" data-duration="4" data-track-index="0" style="position:absolute;left:48px;top:54px;width:80px;height:32px;background:orange">Orange clip</div>
<div id="second" class="clip" data-start="2" data-duration="10" data-track-index="1" style="position:absolute;left:160px;top:84px;width:80px;height:32px;background:blue">Blue clip</div>`
    : '<div id="clip" class="clip" data-start="0" data-duration="1" data-track-index="0">Smoke export</div>';
  const composition = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0"><div id="main" tabindex="-1" data-composition-id="main" data-width="320" data-height="180" data-duration="${dimensions.duration}" style="position:relative;width:320px;height:180px">
${clip}
</div></body></html>`;
  const files = new Map([
    [entry, composition],
    [config, "{}"],
  ]);
  if (editor) {
    files.set(asset, assetSource);
    files.set(scene, sceneSource);
  }
  const versions = () =>
    Object.fromEntries([...files].map(([path, content]) => [path, fileVersion(content)]));
  const history = [snapshot(files, 0, "Create project", createdAt)];
  let currentIndex = 0;
  let nextSeq = 1;
  let editorConnected = false;
  const currentSnapshot = () => history[currentIndex]!;
  const projectRevision = () => (editor ? currentSnapshot().entry.revision : "smoke-revision");
  const navigation = () => {
    const current = currentSnapshot();
    const previous = history[currentIndex - 1];
    const next = history[currentIndex + 1];
    return {
      currentSeq: current.entry.seq,
      currentVersionId: current.entry.versionId,
      revision: current.entry.revision,
      supportsGuardedSteps: true,
      back: previous ? historyPoint(current, previous) : null,
      forward: next ? historyPoint(next, next) : null,
    };
  };
  const workspace = {
    id: "smoke-workspace",
    slug: "smoke",
    name: "Smoke workspace",
    role: "owner",
  };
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
    get revision() {
      return projectRevision();
    },
    exportJob: null,
    activeId: projectId,
    sessionId,
  };
  const opened = () => ({
    ...status,
    ok: true,
    artifact: { id: projectId, kind: "motion-project", projectId, title },
  });
  const models = { provider: "opendesign", mode: "opendesign", models: [], defaults: {} };
  const tree = () => ({
    id: projectId,
    name: title,
    title,
    dir: `/virtual/${projectId}`,
    revision: projectRevision(),
    entryVersion: editor ? fileVersion(files.get(entry)!) : version,
    compositionRevisions: editor ? versions() : { [entry]: projectRevision() },
    files: [...files.keys()],
    compositions: editor ? [entry, scene] : [],
    assetMetadata: {},
    pendingImports: [],
    ...dimensions,
  });
  const jobs = new Map<string, Job>();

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
    [`${projectPath}/info`, dimensions],
    [motionPaths.fonts, { fonts: [] }],
    [`${projectPath}/lint`, { findings: [] }],
    [`${projectPath}/gsap-animations/index.html`, { animations: [], path: "index.html", version }],
    [motionPaths.ffmpeg, { ok: true, available: true, mode: "remote-worker" }],
  ]);

  return createServer(async (request, response) => {
    const { pathname, search, searchParams } = new URL(request.url ?? "/", mockOrigin);
    const method = request.method;
    const legacyGame = /^\/game(?=\/|$)/;
    if (method === "GET" && legacyGame.test(pathname)) {
      response.writeHead(301, {
        "Cache-Control": "public, max-age=300",
        Location: pathname.replace(legacyGame, "/studios/game") + search,
      });
      return response.end();
    }
    if (method === "GET" && pathname === projectPath) return json(response, tree());
    if (method === "GET" && pathname === `${projectPath}/history`) {
      const cursor = navigation();
      const entries = history.map(({ entry: item }, index) => ({
        ...item,
        undone: index > currentIndex,
      }));
      return json(response, {
        projectId,
        ...cursor,
        canUndo: cursor.back !== null,
        canRedo: cursor.forward !== null,
        entries: entries.toReversed(),
      });
    }
    if (method === "GET" && reads.has(pathname)) {
      return json(response, reads.get(pathname));
    }

    if (
      method === "POST" &&
      (pathname === `${motionPaths.projects}/${encodeURIComponent(projectId)}/open` ||
        (pathname === motionPaths.previewOpen && searchParams.get("projectId") === projectId))
    ) {
      request.resume();
      return json(response, opened());
    }

    if (method === "GET") {
      const path =
        pathname === `${projectPath}/file-source`
          ? searchParams.get("path")
          : pathname.startsWith(`${projectPath}/files/`)
            ? decodeURIComponent(pathname.slice(`${projectPath}/files/`.length))
            : null;
      const content = path ? files.get(path) : undefined;
      if (path && content !== undefined) {
        return json(response, {
          path,
          filename: path,
          content,
          version: editor ? fileVersion(content) : version,
        });
      }
      if (path && searchParams.get("optional") === "1") {
        return json(response, { path, content: "", version: null, missing: true });
      }
    }

    if (method === "GET" && pathname === `${projectPath}/preview`) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      const content = files.get(entry)!;
      return response.end(editor ? previewDocument(content, `${projectPath}/preview/`) : content);
    }

    if (
      method === "GET" &&
      pathname === motionPaths.events &&
      searchParams.get("projectId") === projectId
    ) {
      // The editor fixture buffers responses, so stop reconnecting after the handshake.
      if (editorConnected) {
        response.writeHead(204).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      event(response, "connected", { projectId, revision: projectRevision(), ts: createdAt });
      if (editor) {
        editorConnected = true;
        response.end();
      }
      return;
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

    if (editor && method === "POST" && (pathname === stepPath || pathname === guardedStepPath)) {
      let body: {
        direction?: unknown;
        expectedVersionId?: unknown;
        expectedRevision?: unknown;
        expectedTargetVersionId?: unknown;
        expectedTargetRevision?: unknown;
      } | null;
      const rawBody = await requestBody(request);
      try {
        body = JSON.parse(rawBody) as typeof body;
      } catch {
        body = null;
      }
      const direction = typeof body?.direction === "string" ? body.direction.toLowerCase() : null;
      const back = direction === "back" || direction === "undo";
      const forward = direction === "forward" || direction === "redo";
      if (!body || (!back && !forward)) {
        return json(
          response,
          { code: "INVALID_ARGUMENT", error: "Invalid direction", applied: false },
          400,
        );
      }
      const {
        expectedVersionId,
        expectedRevision,
        expectedTargetVersionId,
        expectedTargetRevision,
      } = body;
      const guarded =
        pathname === guardedStepPath ||
        [expectedVersionId, expectedRevision, expectedTargetVersionId, expectedTargetRevision].some(
          (value) => value !== undefined,
        );
      if (
        guarded &&
        (![expectedVersionId, expectedTargetVersionId].every(
          (id) => typeof id === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id),
        ) ||
          ![expectedRevision, expectedTargetRevision].every(
            (revision) => typeof revision === "string" && /^[a-f\d]{64}$/.test(revision),
          ))
      ) {
        return json(
          response,
          {
            code: "INVALID_ARGUMENT",
            error:
              "Supply valid current and target version IDs and revisions for a guarded history step.",
            applied: false,
          },
          400,
        );
      }
      const targetIndex = currentIndex + (back ? -1 : 1);
      const current = currentSnapshot().entry;
      const target = history[targetIndex];
      if (
        guarded &&
        (current.versionId !== expectedVersionId ||
          current.revision !== expectedRevision ||
          target?.entry.versionId !== expectedTargetVersionId ||
          target?.entry.revision !== expectedTargetRevision)
      ) {
        return json(
          response,
          {
            code: "VERSION_CONFLICT",
            error: "The project history changed before this step.",
            applied: false,
            details: { currentVersionId: current.versionId, currentRevision: current.revision },
          },
          409,
        );
      }
      if (!target) {
        return json(
          response,
          {
            code: "INVALID_ARGUMENT",
            error: back ? "Nothing to undo." : "Nothing to redo.",
            applied: false,
          },
          400,
        );
      }
      const { revision, versionId, versionNumber, seq } = target.entry;
      const appliedFiles = fileChanges(files, target.files).map(({ path }) => path);
      files.clear();
      for (const [path, content] of target.files) files.set(path, content);
      currentIndex = targetIndex;
      const cursor = navigation();
      return json(response, {
        ok: true,
        projectId,
        revision,
        versionId,
        versionNumber,
        seq,
        canUndo: cursor.back !== null,
        canRedo: cursor.forward !== null,
        appliedFiles,
        stepLabel: back ? current.label : target.entry.label,
        navigation: cursor,
        writeToken: request.headers["x-hyperframes-write-token"] || randomUUID(),
        entry: { ...target.entry, undone: false },
      });
    }

    if (editor && method === "POST" && pathname === `${projectPath}/text-edits/batch`) {
      const { operations } = JSON.parse(await requestBody(request)) as {
        operations: { id: string; files: FileEdit[]; label?: string }[];
      };
      const committed = new Map<string, EditReceipt>();
      for (const operation of operations) {
        for (const edit of operation.files) {
          const before = files.get(edit.path);
          const currentVersion = before === undefined ? null : fileVersion(before);
          const base = edit.baseVersion;
          const expected =
            base && typeof base === "object"
              ? committed.get(base.after)?.versions[edit.path]
              : base;
          if (expected !== currentVersion) {
            return json(response, {
              committed: [...committed.values()],
              failed: {
                id: operation.id,
                status: 409,
                code: "VERSION_CONFLICT",
                message: `File version changed for ${edit.path}.`,
                path: edit.path,
                currentVersion,
              },
            });
          }
        }
        const parent = currentSnapshot();
        const writtenVersions = Object.fromEntries(
          operation.files.map(({ path, content, patch }) => {
            const updated = content ?? applyPatch(files.get(path) ?? "", patch!);
            files.set(path, updated);
            return [path, fileVersion(updated)];
          }),
        );
        const saved = snapshot(
          files,
          nextSeq++,
          operation.label ?? "Edit composition",
          Date.now(),
          parent.files,
        );
        history.splice(++currentIndex, history.length, saved);
        committed.set(operation.id, {
          id: operation.id,
          versions: writtenVersions,
          changedPaths: saved.entry.files.map(({ path }) => path),
          versionId: saved.entry.versionId,
          revision: saved.entry.revision,
          writeToken: operation.id,
          parentVersionId: parent.entry.versionId,
          parentRevision: parent.entry.revision,
          historySeq: saved.entry.seq,
          coalesced: false,
        });
      }
      return json(response, { committed: [...committed.values()] });
    }

    if (editor && method === "PUT" && pathname === `${projectPath}/selection`) {
      request.resume();
      return json(response, { ok: true });
    }

    const probePrefix = `${projectPath}/file-mutations/probe-elements/`;
    if (editor && method === "POST" && pathname.startsWith(probePrefix)) {
      const { targets } = JSON.parse(await requestBody(request)) as {
        targets: { id?: string; hfId?: string }[];
      };
      const content = files.get(decodeURIComponent(pathname.slice(probePrefix.length))) ?? "";
      return json(response, {
        exists: targets.map(({ id, hfId }) =>
          Boolean(
            (id && content.includes(` id="${id}"`)) ||
            (hfId && content.includes(` data-hf-id="${hfId}"`)),
          ),
        ),
      });
    }

    if (editor && method === "GET" && pathname === motionPaths.integration) {
      return json(response, {
        name: "OpenMotion",
        previewUrl: mockOrigin,
        transport: { type: "streamable-http", url: `${mockOrigin}/mcp`, auth: { mode: "oidc" } },
        tools: [],
      });
    }

    if (editor && method === "POST" && pathname === motionPaths.phaseCall) {
      const { arguments: args } = JSON.parse(await requestBody(request)) as {
        arguments?: { transcript?: { command: string; format?: string } };
      };
      const transcript = args?.transcript;
      if (transcript?.command === "caption_tracks") {
        return json(response, {
          tracks: [
            {
              id: "smoke-captions",
              kind: "caption",
              label: "Smoke captions",
              cueCount: 1,
              settings: { visible: true },
            },
          ],
        });
      }
      if (transcript?.command === "caption_export") {
        const vtt = transcript.format === "vtt";
        return json(response, {
          content: vtt
            ? "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSmoke caption\n"
            : "1\n00:00:00,000 --> 00:00:01,000\nSmoke caption\n",
          mimeType: vtt ? "text/vtt" : "application/x-subrip",
          extension: vtt ? "vtt" : "srt",
        });
      }
    }

    if (editor && method === "GET" && pathname === `${projectPath}/preview/comp/${scene}`) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return response.end(
        previewDocument(
          `<!doctype html><html><head></head><body>${sceneSource}</body></html>`,
          `${projectPath}/preview/`,
        ),
      );
    }
    if (editor && method === "GET" && pathname === `${projectPath}/preview/${scene}`) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return response.end(sceneSource);
    }

    if (editor && method === "GET" && pathname === `${projectPath}/preview/${asset}`) {
      response.writeHead(200, { "Content-Type": "image/svg+xml" });
      return response.end(assetSource);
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
}

if (import.meta.main) {
  const { hostname, port } = new URL(mockOrigin);
  const projectId = motionSmoke.projectId ?? motionSmoke.mockProjectId;
  createMotionMock(projectId).listen(Number(port), hostname);
}
