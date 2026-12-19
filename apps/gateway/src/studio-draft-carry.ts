import { randomBytes } from "node:crypto";
import { studioGame } from "../../../registry/studio.ts";
import { failure } from "./game-session-response.ts";
import { collectDrafts, receiveDrafts } from "./studio-draft-storage.ts";

export const legacyDraftPage = "/auth/draft-carry";
export const draftStart = studioGame.services.auth + "/draft-carry/start";
export const draftResume = "/studio/draft-recovery";
export const draftComplete = studioGame.services.auth + "/draft-carry/complete";
const limit = 4 * 1024 * 1024;

const common = String.raw`
const marker = 'od:studio:draft-key:v1';
const deferred = 'od:studio:draft-resume:v1';
const encode = bytes => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384)
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const importKey = (value, use) => crypto.subtle.importKey('raw', decode(value), 'AES-GCM', false, [use]);
const post = (action, value) => {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  if (value) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'box';
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
};
`;

const start = String.raw`
sessionStorage.removeItem(deferred);
const secret = encode(crypto.getRandomValues(new Uint8Array(32)));
sessionStorage.setItem(marker, JSON.stringify({secret, time: Date.now()}));
post(destination + '#' + secret);
`;

const send = String.raw`
const secret = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (!/^[\w-]{43}$/.test(secret)) throw Error();
${collectDrafts}
const bytes = new TextEncoder().encode(JSON.stringify(payload));
if (bytes.length > 3 * 1024 * 1024 - 40) throw Error();
const iv = crypto.getRandomValues(new Uint8Array(12));
const key = await importKey(secret, 'encrypt');
const sealed = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, bytes);
post(destination, encode(iv) + encode(new Uint8Array(sealed)));
`;

const receive = String.raw`
const resuming = !box;
if (resuming) history.replaceState(null, '', location.pathname);
const stateKey = resuming ? deferred : marker;
const saved = sessionStorage.getItem(stateKey);
sessionStorage.removeItem(stateKey);
const {secret, time, packet = box} = JSON.parse(saved);
const age = Date.now() - time;
if (!Number.isFinite(age) || age < 0 || age > 600000) throw Error();
const key = await importKey(secret, 'decrypt');
const bytes = await crypto.subtle.decrypt({name:'AES-GCM', iv:decode(packet.slice(0,16))}, key, decode(packet.slice(16)));
const payload = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
${receiveDrafts}
location.replace('/studio/');
`;

function page(script: string, legacy: string, destination: string, box = "") {
  const nonce = randomBytes(16).toString("base64");
  const action = destination ? new URL(destination).origin : "'none'";
  const policy = [
    "default-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "style-src 'nonce-" + nonce + "'",
    "script-src 'nonce-" + nonce + "'",
    "form-action " + action,
    "connect-src 'self'",
  ];
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Studio</title>
<meta name="robots" content="noindex"><meta name="viewport" content="width=device-width">
<style nonce="${nonce}">body{margin:12vh auto;padding:0 24px;max-width:32rem;color:#242428;font:16px/1.55 system-ui}h1{font-size:22px}a{color:#4847bd}</style>
<body><main hidden><h1>Some drafts or attachments could not be restored</h1>
<p>Your original drafts are still on the previous site. Go back in this tab to continue editing.</p>
<a href="${legacy}/">Return to the original site</a></main>
<script nonce="${nonce}">(async () => {
if (window.top !== window) throw Error();
const destination = ${JSON.stringify(destination)};
const box = "${box}";
${common}
${script}
})().catch(() => { document.querySelector('main').hidden = false; });</script>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "private, no-store",
        "content-security-policy": policy.join("; "),
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "strict-origin",
      },
    },
  );
}

export async function draftPage(request: Request, path: string, legacy: string, studio: string) {
  const headers = request.headers;
  if (
    legacy === studio ||
    headers.get("sec-fetch-mode") !== "navigate" ||
    headers.get("sec-fetch-dest") !== "document" ||
    new URL(request.url).search
  )
    return failure(403);
  if (path === draftResume) {
    if (request.method !== "GET" || headers.has("origin")) return failure(403);
    return page(receive, legacy, "");
  }
  if (path === draftStart) {
    if (
      request.method !== "GET" ||
      headers.get("sec-fetch-site") !== "same-origin" ||
      (headers.has("origin") && headers.get("origin") !== studio)
    )
      return failure(403);
    return page(start, legacy, legacy + legacyDraftPage);
  }
  if (
    request.method !== "POST" ||
    headers.get("origin") !== (path === legacyDraftPage ? studio : legacy) ||
    headers.get("content-type") !== "application/x-www-form-urlencoded"
  )
    return failure(403);
  if (path === legacyDraftPage) return page(send, legacy, studio + draftComplete);
  if (path !== draftComplete) return failure(404);
  const length = Number(headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length < 42 || length > limit) return failure(413);
  const body = await request.text();
  if (body.length !== length || !/^box=[\w-]+$/u.test(body)) return failure(400);
  return page(receive, legacy, "", body.slice(4));
}
