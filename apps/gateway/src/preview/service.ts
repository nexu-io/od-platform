import { timingSafeEqual } from "node:crypto";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import { PR_PREVIEW_PATH } from "../../../../registry/pr-preview.ts";
import { assetMimeType, setAssetHeaders } from "../asset-headers.ts";
import { digest } from "../motion-metadata.ts";
import type { AccessVerifier } from "./access.ts";
import {
  checkExpiry,
  MAX_PREVIEW_BYTES,
  previewHost,
  readSelection,
  validateBundle,
  verifyReceipt,
  type PreviewRecord,
  type PreviewEnvironment,
  type Receipt,
  type Selection,
  type Source,
} from "./model.ts";
import type { PreviewObjectStore } from "./store.ts";

export interface PreviewServiceOptions {
  environment: PreviewEnvironment;
  domain: string;
  sources: readonly Source[];
  publicKey: string;
  controlToken: string;
  reservedAudiences: readonly string[];
  store: PreviewObjectStore;
  access: AccessVerifier;
  clock: () => number;
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
};
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: privateHeaders });
const denied = (status: number) => reply({ error: "preview_unavailable" }, status);
const recordKey = (host: string) => `records/${host}.json`;
const assetKey = (receipt: Receipt, hash: string) =>
  `graphs/${receipt.host}/${receipt.sha}/${receipt.graphHash}/${hash}`;

async function boundedJson(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing preview request");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > Math.ceil((MAX_PREVIEW_BYTES * 4) / 3) + 1_000_000)
        throw new Error("Preview request too large");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function summary(receipt: Receipt, status: string) {
  const {
    environment,
    repo,
    app,
    pr,
    sha,
    run,
    workflowId,
    artifact,
    artifactHash,
    sourceSha,
    host,
    issuedAt,
    expiresAt,
    graphHash,
    accessAppId,
    accessPolicyHash,
    testBaseDigest,
  } = receipt;
  return {
    status,
    url: `https://${host}${PR_PREVIEW_PATH}/${sha}/index.html`,
    issuedAt,
    expiresAt,
    audit: {
      environment,
      repo,
      app,
      pr,
      sha,
      run,
      workflowId,
      artifact,
      artifactHash,
      sourceSha,
      host,
      graphHash,
      accessAppId,
      accessPolicyHash,
      testBaseDigest,
    },
  };
}

export function createPreviewService(options: PreviewServiceOptions) {
  const {
    environment,
    domain,
    sources,
    publicKey,
    controlToken,
    reservedAudiences,
    store,
    access,
    clock,
  } = options;
  const controlHost = `od-pr-control.${domain}`;
  if (
    !/^(?:[a-z0-9-]+\.)*powerformer\.net$/u.test(domain) ||
    controlToken.length < 32 ||
    !sources.length ||
    !reservedAudiences.length ||
    reservedAudiences.some((aud) => !/^[a-f0-9]{64}$/u.test(aud)) ||
    new Set(sources.map((item) => item.hostLabel)).size !== sources.length ||
    new Set(sources.map((item) => item.repo)).size !== sources.length ||
    sources.some(
      (item) =>
        !/^[a-z0-9-]+\/[a-z0-9-]+$/u.test(item.repo) ||
        !/^[a-z0-9-]{1,32}$/u.test(item.hostLabel) ||
        !/^[a-z0-9-]+$/u.test(item.app) ||
        !Number.isSafeInteger(item.workflowId) ||
        item.workflowId <= 0,
    )
  )
    throw new Error("Invalid preview configuration");
  const decode = (value: unknown) => verifyReceipt(value, publicKey, sources, domain, environment);
  async function read(host: string) {
    const object = await store.read(recordKey(host));
    if (!object) return;
    const value: unknown = JSON.parse(Buffer.from(object.bytes).toString("utf8"));
    if (
      !isRecord(value) ||
      typeof value.revoked !== "boolean" ||
      !Array.isArray(value.retired) ||
      !value.retired.every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/u.test(sha)) ||
      !Array.isArray(value.cleanup) ||
      !value.cleanup.every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/u.test(sha))
    )
      throw new Error("Invalid preview record");
    const { signed, receipt } = decode(value.signed);
    if (receipt.host !== host) throw new Error("Invalid preview record host");
    const state: PreviewRecord = {
      signed,
      retired: value.retired,
      revoked: value.revoked,
      cleanup: value.cleanup,
    };
    return { revision: object.revision, state, receipt };
  }
  async function commit(host: string, state: PreviewRecord, expected?: string) {
    return store.write(recordKey(host), Buffer.from(JSON.stringify(state)), expected);
  }
  async function retire(current: NonNullable<Awaited<ReturnType<typeof read>>>) {
    if (current.state.revoked) return true;
    return commit(
      current.receipt.host,
      {
        ...current.state,
        revoked: true,
        cleanup: [...new Set([...current.state.cleanup, current.receipt.sha])],
      },
      current.revision,
    );
  }
  async function revoked(receipt: Receipt) {
    return (await store.read(`revocations/${receipt.host}/${receipt.sha}`)) !== undefined;
  }
  async function live(current: NonNullable<Awaited<ReturnType<typeof read>>>) {
    if (current.state.revoked) return false;
    if (
      !reservedAudiences.includes(current.receipt.accessAudience) &&
      current.receipt.expiresAt > clock() &&
      !(await revoked(current.receipt))
    )
      return true;
    await retire(current);
    return false;
  }
  async function matching(
    current: NonNullable<Awaited<ReturnType<typeof read>>>,
    receipt: Receipt,
  ) {
    if (
      current.receipt.graphHash !== receipt.graphHash ||
      current.receipt.accessAudience !== receipt.accessAudience ||
      current.receipt.accessAppId !== receipt.accessAppId ||
      current.receipt.accessPolicyHash !== receipt.accessPolicyHash ||
      current.receipt.testBaseDigest !== receipt.testBaseDigest ||
      !(await live(current))
    )
      return denied(409);
    return reply(summary(current.receipt, "active"));
  }
  async function publish(selection: Selection, value: Record<string, unknown>) {
    const { signed, receipt } = decode(value.receipt);
    if (
      receipt.repo !== selection.repo ||
      receipt.pr !== selection.pr ||
      receipt.sha !== selection.sha
    )
      return denied(400);
    const files = validateBundle(value.files, receipt);
    if (reservedAudiences.includes(receipt.accessAudience)) return denied(403);
    const current = await read(receipt.host);
    if (current?.receipt.sha === receipt.sha) return matching(current, receipt);
    if (current?.state.retired.includes(receipt.sha)) return denied(409);
    checkExpiry(receipt, clock());
    if (await revoked(receipt)) return denied(409);
    const audienceKey = `audiences/${receipt.accessAudience}`;
    const binding = Buffer.from(receipt.host);
    if (!(await store.write(audienceKey, binding))) {
      const existing = await store.read(audienceKey);
      if (!existing || Buffer.from(existing.bytes).toString("utf8") !== receipt.host)
        return denied(409);
    }
    const objects = [...new Map([...files].map(([path, bytes]) => [receipt.files[path]!, bytes]))];
    for (let offset = 0; offset < objects.length; offset += 8) {
      const written = await Promise.all(
        objects.slice(offset, offset + 8).map(async ([hash, bytes]) => {
          const key = assetKey(receipt, hash);
          if (await store.write(key, bytes)) return true;
          const existing = await store.read(key);
          return existing !== undefined && digest(existing.bytes) === hash;
        }),
      );
      if (written.some((ok) => !ok)) return denied(409);
    }
    checkExpiry(receipt, clock());
    if (await revoked(receipt)) return denied(409);
    const retired = current ? [...current.state.retired, current.receipt.sha] : [];
    if (retired.length > 2_000) return denied(409);
    const cleanup = current ? [...new Set([...current.state.cleanup, current.receipt.sha])] : [];
    if (
      !(await commit(receipt.host, { signed, retired, revoked: false, cleanup }, current?.revision))
    ) {
      const latest = await read(receipt.host);
      return latest?.receipt.sha === receipt.sha ? matching(latest, receipt) : denied(409);
    }
    return reply(summary(receipt, "active"), 201);
  }
  async function control(request: Request, path: string) {
    const supplied = request.headers.get("authorization") ?? "";
    if (
      !timingSafeEqual(Buffer.from(digest(supplied)), Buffer.from(digest(`Bearer ${controlToken}`)))
    )
      return denied(403);
    if (request.method !== "POST") return denied(405);
    const value = await boundedJson(request);
    if (!isRecord(value)) return denied(400);
    const selection = readSelection(value);
    const publisher = sources.find((item) => item.repo === selection.repo);
    if (!publisher) return denied(403);
    if (path === "publish") return publish(selection, value);
    const current = await read(previewHost(publisher, selection.pr, domain));
    if (!current || current.receipt.sha !== selection.sha) return denied(404);
    if (path === "status")
      return reply(summary(current.receipt, (await live(current)) ? "active" : "revoked"));
    if (path === "revoke") {
      if (!(await retire(current))) return denied(409);
      return reply(summary(current.receipt, "revoked"));
    }
    return denied(404);
  }
  async function serve(request: Request, host: string, path: string) {
    if (!["GET", "HEAD"].includes(request.method) || request.headers.has("service-worker"))
      return denied(404);
    if (
      !sources.some(
        (item) => host.startsWith(`od-pr-${item.hostLabel}-`) && host.endsWith(`.${domain}`),
      )
    )
      return denied(404);
    const current = await read(host);
    if (!current) return denied(404);
    const receipt = current.receipt;
    if (
      reservedAudiences.includes(receipt.accessAudience) ||
      !(await access(request, receipt.accessAudience))
    )
      return denied(403);
    if (!(await live(current))) return denied(404);
    const prefix = `${receipt.sha}/`;
    if (!path.startsWith(prefix)) return denied(404);
    const file = path.slice(prefix.length);
    if (!Object.hasOwn(receipt.files, file)) return denied(404);
    const hash = receipt.files[file]!;
    const object = await store.read(assetKey(receipt, hash));
    if (
      !object ||
      digest(object.bytes) !== hash ||
      receipt.expiresAt <= clock() ||
      (await revoked(receipt)) ||
      (await store.read(recordKey(host)))?.revision !== current.revision
    )
      return denied(404);
    const headers = new Headers(privateHeaders);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Origin-Agent-Cluster", "?1");
    setAssetHeaders(
      headers,
      assetMimeType(file) || "application/octet-stream",
      privateHeaders["Cache-Control"],
    );
    if (!headers.has("Content-Security-Policy"))
      headers.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
    return new Response(request.method === "HEAD" ? null : Buffer.from(object.bytes), { headers });
  }
  async function sweep() {
    for (const key of await store.keys("records/")) {
      const host = key.slice("records/".length, -".json".length);
      if (
        !key.endsWith(".json") ||
        !sources.some(
          (item) => host.startsWith(`od-pr-${item.hostLabel}-`) && host.endsWith(`.${domain}`),
        )
      )
        continue;
      try {
        const current = await read(host);
        if (!current) continue;
        await live(current);
        const latest = await read(host);
        if (!latest) continue;
        for (const sha of latest.state.cleanup) {
          await store.removeGraph(`graphs/${host}/${sha}/`);
        }
        if (latest.state.cleanup.length)
          await commit(host, { ...latest.state, cleanup: [] }, latest.revision);
      } catch {
        console.warn("Preview cleanup deferred");
      }
    }
  }
  const handle = async (request: Request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${PR_PREVIEW_PATH}/`)) return denied(404);
    const path = url.pathname.slice(PR_PREVIEW_PATH.length + 1);
    try {
      return await (url.host === controlHost
        ? control(request, path)
        : serve(request, url.host, path));
    } catch {
      console.warn("Preview request rejected or unavailable");
      return denied(503);
    }
  };
  return Object.assign(handle, { sweep });
}
