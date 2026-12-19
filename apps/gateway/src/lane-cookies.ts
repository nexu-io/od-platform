import { cookieName } from "./proxy-response.ts";

const motionSession = /^omm_(?:session|sso_session_[a-f0-9]{16})$/u;
const gameSession = /^om_(?:session|sso_session(?:_[a-f0-9]{32})?)$/u;
const transaction =
  /^(?:oidc_silent_[a-f0-9]{16}|onetap_ctx(?:_[a-f0-9]{16})?|oidc_tx|desktop_oidc_ctx|auth_attr)$/u;

function allowed(name: string, motion: boolean, all: boolean) {
  const prefix = motion ? "omm_" : "om_";
  return (
    (motion ? motionSession : gameSession).test(name) ||
    name === prefix + "oidc_intent" ||
    (all && name.startsWith(prefix) && transaction.test(name.slice(prefix.length)))
  );
}

export function laneCookies(headers: Headers, motion: boolean) {
  const pairs = new Map<string, string>();
  const session: string[] = [];
  let hasSessionCookie = false;
  let present = false;
  for (const part of headers.get("cookie")?.split(";") ?? []) {
    const pair = part.trim();
    const name = cookieName(pair);
    if (!allowed(name, motion, true)) continue;
    if (pairs.has(name) || !pair.startsWith(name + "=") || /[\s,]/u.test(pair)) return;
    pairs.set(name, pair);
    if (allowed(name, motion, false)) session.push(pair);
    if ((motion ? motionSession : gameSession).test(name)) {
      hasSessionCookie = true;
      if (pair.length > name.length + 1) present = true;
    }
  }
  return {
    hasSessionCookie,
    present,
    session: session.join("; "),
    all: [...pairs.values()].join("; "),
    names: [...pairs.keys()],
  };
}

function attribute(attrs: string[], name: string) {
  const part = attrs.findLast((a) => a.split("=", 1)[0]?.trim().toLowerCase() === name);
  return part?.slice(part.indexOf("=") + 1).trim();
}

function cleared(attrs: string[]) {
  const age = attribute(attrs, "max-age");
  if (age !== undefined) return age === "0";
  const expires = attribute(attrs, "expires");
  return expires !== undefined && Date.parse(expires) <= Date.now();
}

export function scopedCookie(cookie: string, path: string) {
  const [pair = "", ...attrs] = cookie.split(";");
  const lifetime = attrs.flatMap((a) => {
    const match = /^\s*(max-age|expires)\s*=\s*(.+)$/iu.exec(a);
    return match ? [` ${match[1]}=${match[2]?.trim()}`] : [];
  });
  return [pair, ...lifetime, " Secure", " HttpOnly", " SameSite=Lax", " Path=" + path].join(";");
}

export function clearsMotionSession(headers: Headers, names: string[]) {
  const removed = new Set(headers.getSetCookie().map(cookieName));
  const sessions = names.filter((name) => motionSession.test(name));
  return sessions.length > 0 && sessions.every((name) => removed.has(name));
}

export function copyLaneCookies(
  source: Headers,
  dest: Headers,
  base: string,
  logout: boolean,
  motion = base !== "/",
  transactionPath?: string,
) {
  for (const raw of source.getSetCookie()) {
    const [pair = "", ...attrs] = raw.split(";");
    const name = cookieName(pair);
    if (!allowed(name, motion, true) || !pair.startsWith(name + "=")) continue;
    if (logout && !name.endsWith("_oidc_intent") && !(pair === name + "=" && cleared(attrs)))
      continue;
    if (transactionPath && !allowed(name, motion, false)) {
      dest.append("set-cookie", scopedCookie(name + "=; Max-Age=0", base));
      dest.append("set-cookie", scopedCookie(raw, transactionPath));
      continue;
    }
    const original = attribute(attrs, "path");
    const path =
      base === "/" && (original === "/auth" || original === "/auth/one-tap") ? original : base;
    dest.append("set-cookie", scopedCookie(raw, path));
  }
}
