export const GAME_PRODUCT = "game";
export const GAME_AUTH_PREFIX = "/auth/game";

export function isGameAuthPath(path: string): boolean {
  return path === GAME_AUTH_PREFIX || path.startsWith(`${GAME_AUTH_PREFIX}/`);
}

export const GAME_APP_ALIAS = "/game/app";

export function isGameAppAlias(path: string) {
  return path === GAME_APP_ALIAS || path.startsWith(GAME_APP_ALIAS + "/");
}

export function gamePageTarget(path: string, base: string) {
  const root = [GAME_APP_ALIAS, base + "/app", "/game", base].find(
    (prefix) => path === prefix || path.startsWith(prefix + "/"),
  );
  if (!root) return;
  const suffix = path.slice(root.length);
  if (!suffix || suffix === "/") return root === base ? path : base;
  if (root === "/game" && /^\/editor\/?$/u.test(suffix)) return;
  if (/^\/(?:explore|editor(?:\/[\w~-]+)?|play(?:\/[\w~-]+)?)\/?$/u.test(suffix))
    return base + suffix;
}

export function gameQueryTarget(search: string, hash: string, base: string) {
  const query = new URLSearchParams(search);
  if (
    query.get("page") !== GAME_PRODUCT ||
    ["page", "game", "id"].some((key) => query.getAll(key).length > 1) ||
    ["checkout", "project", "session", "editor", "template", "section"].some((key) =>
      query.has(key),
    ) ||
    ["templates", "hostChrome", "embed"].some((key) => query.getAll(key).includes("1")) ||
    hash.startsWith("#project/")
  )
    return;
  const useId = !query.get("game") && Boolean(query.get("id"));
  const keep = search
    .slice(1)
    .split("&")
    .flatMap((field) => {
      const key = new URLSearchParams(field).keys().next().value;
      if (key === "page" || (key === GAME_PRODUCT && useId)) return [];
      if (key === "id") return useId ? ["game" + field.slice(field.indexOf("="))] : [];
      return [field];
    });
  return base + (keep.length ? "?" + keep.join("&") : "") + hash;
}
