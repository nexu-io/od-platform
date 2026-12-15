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
  let present = false;
  for (const part of headers.get("cookie")?.split(";") ?? []) {
    const pair = part.trim();
    const name = cookieName(pair);
    if (!allowed(name, motion, true)) continue;
    if (pairs.has(name) || !pair.startsWith(name + "=") || /[\s,]/u.test(pair)) return;
    pairs.set(name, pair);
    if (allowed(name, motion, false)) session.push(pair);
    if ((motion ? motionSession : gameSession).test(name) && pair.length > name.length + 1)
      present = true;
  }
  return {
    present,
    session: session.join("; "),
    all: [...pairs.values()].join("; "),
    names: [...pairs.keys()],
  };
}

export function scopedCookie(cookie: string, path: string) {
  const [pair = "", ...attrs] = cookie.split(";");
  const lifetime = attrs.filter((a) => /^\s*(?:max-age|expires)=/iu.test(a));
  return [pair, ...lifetime, " Secure", " HttpOnly", " SameSite=Lax", " Path=" + path].join(";");
}

export function copyLaneCookies(source: Headers, dest: Headers, base: string, logout: boolean) {
  const motion = base !== "/";
  for (const raw of source.getSetCookie()) {
    const [pair = "", ...attrs] = raw.split(";");
    const name = cookieName(pair);
    if (!allowed(name, motion, true) || !pair.startsWith(name + "=")) continue;
    if (
      logout &&
      !name.endsWith("_oidc_intent") &&
      !(pair === name + "=" && attrs.some((a) => /^\s*max-age=0$/iu.test(a)))
    )
      continue;
    const original = attrs.find((a) => /^\s*path=/iu.test(a))?.split("=")[1];
    const path =
      !motion && (original === "/auth" || original === "/auth/one-tap") ? original : base;
    dest.append("set-cookie", scopedCookie(raw, path));
  }
}
