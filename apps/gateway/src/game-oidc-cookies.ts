import { GAME_AUTH_PREFIX } from "../../../registry/game-routing.ts";

export const gameCookiePrefix = "og_";
const persistent = /^om_(?:session|sso_session(?:_[a-f0-9]{32})?|oidc_intent)$/u;
const transaction = /^om_(?:oidc_tx|oidc_silent_[a-f0-9]{16}|auth_attr)$/u;

function allowed(name: string, auth: boolean) {
  return persistent.test(name) || (auth && transaction.test(name));
}

function hasSession(jar: Map<string, string>) {
  for (const [key, pair] of jar) {
    if (key !== "om_oidc_intent" && persistent.test(key) && pair !== key + "=") return true;
  }
  return false;
}

export function browserSessions(headers: Headers, auth: boolean, includeMotion: boolean) {
  const motion = new Map<string, string>();
  const game = new Map<string, string>();
  for (const field of headers.get("cookie")?.split(";") ?? []) {
    const pair = field.trim();
    const equals = pair.indexOf("=");
    if (equals < 1) continue;
    const key = pair.slice(0, equals);
    const own = key.startsWith(gameCookiePrefix);
    if (!own && !includeMotion) continue;
    const name = own ? "om_" + key.slice(gameCookiePrefix.length) : key;
    if (!allowed(name, own && auth)) continue;
    const jar = own ? game : motion;
    const value = pair.slice(equals + 1);
    if (jar.has(name) || /[\s,]/u.test(value)) return;
    jar.set(name, name + "=" + value);
  }
  return {
    game: [...game.values()].join("; "),
    motion: [...motion.values()].join("; "),
    hasGame: hasSession(game),
    hasMotion: hasSession(motion),
  };
}

export function scopeGameCookies(headers: Headers) {
  const cookies = headers.getSetCookie();
  headers.delete("set-cookie");
  for (const cookie of cookies) {
    const [pair = "", ...attributes] = cookie.split(";");
    const name = pair.split("=", 1)[0] ?? "";
    if (!pair.includes("=") || !allowed(name, true)) continue;
    const keep = attributes.filter(
      (part) => !/^\s*(?:domain|path|secure|httponly)\s*(?:=|$)/iu.test(part),
    );
    const paths = persistent.test(name) ? [GAME_AUTH_PREFIX, "/api/game"] : [GAME_AUTH_PREFIX];
    for (const path of paths) {
      headers.append(
        "set-cookie",
        [gameCookiePrefix + pair.slice(3), ...keep, " Secure", " HttpOnly", " Path=" + path].join(
          ";",
        ),
      );
    }
  }
}
