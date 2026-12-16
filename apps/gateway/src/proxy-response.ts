function stripServicePath(path: string, prefix: string): string | undefined {
  if (!prefix) return undefined;
  if (path === prefix) return "/";
  if (path.startsWith(`${prefix}/`)) return path.slice(prefix.length);
}

export function cookieName(pair: string): string {
  return pair.split("=", 1)[0]?.trim() ?? "";
}

export function scopeCookies(
  headers: Headers,
  requestPath: string,
  prefix: string,
  allowedSharedCookie: string | undefined,
  permitsCookie: (pair: string) => boolean,
  scopeOverride?: string,
): void {
  const cookies = headers.getSetCookie();
  if (cookies.length === 0) return;
  const [, route, apiName] = requestPath.split("/");
  const scope = (
    scopeOverride ?? (route === "api" && apiName ? `/api/${apiName}` : `/${route}`)
  ).replaceAll(";", "%3B");
  const defaultPath = requestPath.slice(0, requestPath.lastIndexOf("/")) || "/";
  headers.delete("set-cookie");
  for (const cookie of cookies) {
    const [pair = "", ...attributes] = cookie.split(";");
    if (!permitsCookie(pair)) continue;
    const sharedSession = pair.includes("=") && cookieName(pair) === allowedSharedCookie;
    const scoped = [pair];
    let hasPath = false;
    for (const attribute of attributes) {
      const equals = attribute.indexOf("=");
      const name = (equals === -1 ? attribute : attribute.slice(0, equals)).trim().toLowerCase();
      if (name === "domain") continue;
      if (name !== "path") {
        scoped.push(attribute);
        continue;
      }
      hasPath = true;
      const value = attribute.slice(equals + 1).trim();
      const path = stripServicePath(value, prefix) ?? value;
      const inScope =
        (sharedSession && path === "/") || stripServicePath(path, scope) !== undefined;
      scoped.push(` Path=${inScope ? path : scope}`);
    }
    if (!hasPath && stripServicePath(defaultPath, scope) === undefined)
      scoped.push(` Path=${scope}`);
    headers.append("set-cookie", scoped.join(";"));
  }
}

export function rewriteLocation(
  headers: Headers,
  target: URL,
  prefix: string,
  incoming: URL,
): void {
  const location = headers.get("location");
  if (!prefix || !location) return;
  const redirect = URL.parse(location, target);
  if (!redirect || redirect.origin !== target.origin) return;
  const path = stripServicePath(redirect.pathname, prefix);
  if (!path) return;
  const origin = path.startsWith("//") ? incoming.origin : "";
  const suffix = /[?#].*$/.exec(redirect.href)?.[0] ?? "";
  headers.set("location", `${origin}${path}${suffix}`);
}

export function filterCookies(headers: Headers, permitsCookie: (pair: string) => boolean): void {
  const cookie = headers.get("cookie");
  if (!cookie) return;
  const pairs = cookie.split(";");
  const remaining = pairs.filter(permitsCookie);
  if (remaining.length === pairs.length) return;
  if (remaining.some((pair) => pair.trim())) headers.set("cookie", remaining.join(";"));
  else headers.delete("cookie");
}
