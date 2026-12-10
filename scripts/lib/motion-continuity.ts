import { createHash, randomUUID } from "node:crypto";
import { get } from "node:https";
import matrix from "../fixtures/motion-continuity.json" with { type: "json" };
import { motionContinuityAccess } from "./env.ts";

export const phases = ["baseline", "precise", "restored"] as const;
type Phase = (typeof phases)[number];

const samples = matrix.samples as [string, string, string, string][];
const matrixDigest = createHash("sha256").update(JSON.stringify(matrix)).digest("hex");

export function approvedOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Only the approved fixed Test or private staging origin is allowed");
  }
  if (
    !["https://apps-test.powerformer.net", "https://apps-staging.open-design.ai"].includes(
      url.origin,
    ) ||
    url.href !== url.origin + "/"
  )
    throw new Error("Only the approved fixed Test or private staging origin is allowed");
  return url.origin;
}

const sha = /^[a-f0-9]{64}$/u;
export function oldAsset(path?: string, hash?: string) {
  if (path === undefined && hash === undefined) return undefined;
  if (!path || !/^\/assets\/[\w.-]+\.(?:js|css)$/u.test(path) || !hash || !sha.test(hash)) {
    throw new Error("Supply a prior immutable JS/CSS path and SHA-256");
  }
  return { path, hash };
}

type CaptureRow = { id: string; result: string; status?: number; media?: string; hash?: string };
export type Capture = {
  origin: string;
  phase: Phase;
  run: string;
  matrixDigest: string;
  started: string;
  ended: string;
  asset?: ReturnType<typeof oldAsset>;
  rows: CaptureRow[];
};
type ProofRow = {
  id: string;
  run: string;
  owner: string;
  target: string;
  digest: string;
  passed: boolean;
};
type Proof = {
  states: { run: string; routeDigest: string; gameTarget: string }[];
  rows: ProofRow[];
};
type HttpRead = {
  status: number;
  type: string;
  location?: string | undefined;
  challenge?: string | undefined;
  body?: Buffer;
};

function mediaType(type: string) {
  if (type.includes("text/html")) return "html";
  if (type.includes("json")) return "json";
  if (/javascript|text\/css|image\/svg\+xml/u.test(type)) return "asset";
  return "other";
}

function readSample(
  origin: string,
  path: string,
  id: string,
  kind: string,
  run: string,
  access: ReturnType<typeof motionContinuityAccess>,
): Promise<HttpRead> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, origin);
    if (url.origin !== origin) return reject(new Error("Unexpected origin"));
    get(
      url,
      {
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: kind === "mcp" || id === "events" ? "text/event-stream" : "*/*",
          "X-OD-Motion-Continuity": run + ":" + id,
          "Cache-Control": "no-cache",
          ...access,
        },
      },
      (response) => {
        const { statusCode: status = 0, headers } = response;
        const type = headers["content-type"] ?? "";
        const result = {
          status,
          type,
          location: headers.location,
          challenge: headers["www-authenticate"],
        };
        const bodyAllowed =
          kind === "asset"
            ? mediaType(type) === "asset"
            : ["issuer", "resource"].includes(kind) && mediaType(type) === "json";
        if (status !== 200 || !bodyAllowed) {
          response.destroy();
          resolve(result);
          return;
        }
        const body: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > (kind === "asset" ? 32 * 1024 * 1024 : 64 * 1024))
            response.destroy(new Error("Response too large"));
          else body.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => resolve({ ...result, body: Buffer.concat(body) }));
      },
    ).on("error", reject);
  });
}

export function inspect(
  id: string,
  kind: string,
  path: string,
  origin: string,
  response: HttpRead,
  expectedHash?: string,
): CaptureRow {
  const status = response.status;
  const media = mediaType(response.type);
  const location = response.location;
  const redirect = location ? new URL(location, origin) : undefined;
  const access = redirect?.pathname.includes("/cdn-cgi/access/login");
  let ok = false;
  let hash: string | undefined;
  if (kind === "document" || kind === "legacy-game") {
    ok = status === 200 && media === "html";
    if (kind === "legacy-game" && status === 301) {
      ok = redirect?.href === new URL("/studios" + path, origin).href;
    }
  } else if (kind === "not-found") {
    ok = status === 404 && media === "html";
  } else if (kind === "protected") {
    ok = [401, 403].includes(status) && media === "json";
  } else if (kind === "json") {
    ok = status === 200 && media === "json";
  } else if (kind === "mcp") {
    ok =
      status === 401 &&
      (response.challenge ?? "").includes(
        'resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"',
      );
  } else if (kind === "issuer" || kind === "resource") {
    if (status === 200 && media === "json") {
      const body = JSON.parse(response.body?.toString("utf8") ?? "{}") as {
        issuer?: string;
        authorization_endpoint?: string;
        token_endpoint?: string;
        registration_endpoint?: string;
        resource?: string;
        authorization_servers?: string[];
      };
      ok =
        kind === "issuer"
          ? body.issuer === origin &&
            body.authorization_endpoint === origin + "/oauth/authorize" &&
            body.token_endpoint === origin + "/oauth/token" &&
            body.registration_endpoint === origin + "/oauth/register"
          : body.resource === origin + "/mcp" &&
            Array.isArray(body.authorization_servers) &&
            body.authorization_servers.length === 1 &&
            body.authorization_servers[0] === origin;
    }
  } else if (kind === "asset" && status === 200 && media === "asset" && response.body?.length) {
    hash = createHash("sha256").update(response.body).digest("hex");
    ok = !expectedHash || expectedHash === hash;
  }
  return {
    id,
    status,
    media,
    result: access ? "access-blocked" : ok ? "ok" : "http-mismatch",
    ...(hash && { hash }),
  };
}

export async function capture(
  origin: string,
  phase: Phase,
  asset?: ReturnType<typeof oldAsset>,
): Promise<Capture> {
  approvedOrigin(origin);
  oldAsset(asset?.path, asset?.hash);
  const access = motionContinuityAccess();
  const run = randomUUID();
  const started = new Date().toISOString();
  const rows: CaptureRow[] = [];
  for (const [id, method, samplePath, kind] of samples) {
    const path = id === "old-chunk" ? asset?.path : samplePath;
    if (kind === "receipt" || !path) {
      rows.push({ id, result: kind === "receipt" ? "receipt-required" : "asset-required" });
      continue;
    }
    try {
      if (method !== "GET") throw new Error("Only read-only GET probes are allowed");
      const response = await readSample(origin, path, id, kind, run, access);
      rows.push(
        inspect(id, kind, path, origin, response, id === "old-chunk" ? asset?.hash : undefined),
      );
    } catch {
      rows.push({ id, result: "request-failed" });
    }
  }
  return {
    origin,
    phase,
    run,
    matrixDigest,
    started,
    ended: new Date().toISOString(),
    asset,
    rows,
  };
}

function validCapture(row: CaptureRow, kind: string) {
  if (kind === "receipt") return row.result === "receipt-required" && row.status === undefined;
  if (row.result !== "ok") return false;
  if (kind === "legacy-game" && row.status === 301) return typeof row.media === "string";
  if (kind === "protected") return [401, 403].includes(row.status!) && row.media === "json";
  if (kind === "mcp") return row.status === 401;
  if (kind === "not-found") return row.status === 404 && row.media === "html";
  if (row.status !== 200) return false;
  if (kind === "asset") return row.media === "asset" && Boolean(row.hash && sha.test(row.hash));
  if (["document", "legacy-game"].includes(kind)) return row.media === "html";
  return ["json", "issuer", "resource"].includes(kind) && row.media === "json";
}

export function sign(captures: Capture[], proof: Proof) {
  const [baseline, precise, restored] = captures;
  if (
    captures.length !== phases.length ||
    captures.some(
      (item, i) =>
        item.phase !== phases[i] ||
        item.matrixDigest !== matrixDigest ||
        item.rows.length !== samples.length ||
        item.origin !== baseline?.origin ||
        JSON.stringify(item.asset) !== JSON.stringify(baseline?.asset),
    ) ||
    new Set(captures.map((item) => item.run)).size !== 3 ||
    !baseline ||
    !precise ||
    !restored ||
    Date.parse(baseline.ended) > Date.parse(precise.started) ||
    Date.parse(precise.ended) > Date.parse(restored.started) ||
    captures.some((item) => !(Date.parse(item.started) <= Date.parse(item.ended)))
  )
    throw new Error("Require three ordered, distinct captures against the same origin and asset");
  approvedOrigin(baseline.origin);
  oldAsset(baseline.asset?.path, baseline.asset?.hash);
  const states = captures.map((item) => proof.states.filter((row) => row.run === item.run));
  const [before, candidate, after] = states.map(([row]) => row);
  const switched =
    proof.states.length === phases.length &&
    states.every(
      ([row, duplicate]) =>
        row &&
        !duplicate &&
        sha.test(row.routeDigest) &&
        /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)?$/u.test(row.gameTarget),
    ) &&
    before?.routeDigest === after?.routeDigest &&
    before?.routeDigest !== candidate?.routeDigest &&
    before?.gameTarget === after?.gameTarget &&
    before?.gameTarget !== candidate?.gameTarget;
  return samples.map(([id, , , kind]) => {
    const observations = captures.map((item) => item.rows.filter((row) => row.id === id));
    const receipts = captures.map((item) =>
      proof.rows.filter((row) => row.id === id && row.run === item.run),
    );
    const observed = observations.map(([row]) => row);
    const evidence = receipts.map(([row]) => row);
    const first = evidence[0];
    const http =
      observations.every(
        ([row, duplicate]) =>
          row &&
          !duplicate &&
          validCapture(row, kind) &&
          (id !== "old-chunk" || (baseline.asset && row.hash === baseline.asset.hash)),
      ) && observed.every((row) => JSON.stringify(row) === JSON.stringify(observed[0]));
    const owner = receipts.every(
      ([row, duplicate]) =>
        row &&
        !duplicate &&
        row.passed === true &&
        row.owner === matrix.owner &&
        /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)?$/u.test(row.target) &&
        sha.test(row.digest) &&
        row.target === first?.target &&
        row.digest === first?.digest,
    );
    return {
      id,
      capture: kind === "receipt" ? "receipt-only" : http ? "match" : "hold",
      owner,
      switched,
      result: http && owner && switched ? "pass" : "hold",
    };
  });
}
