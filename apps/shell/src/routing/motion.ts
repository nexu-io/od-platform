import { isInAppPath } from "@opendesignai/contracts";
import {
  motionExitAliases,
  motionMount,
  type MotionMount,
} from "../../../../registry/shell-mount.ts";

function aliasPath(pathname: string) {
  if (!motionExitAliases.test(pathname)) return;
  return pathname
    .slice(motionMount.mountBase.length)
    .replace(/^\/community(?=\/|$)/u, "/explore/community")
    .replace(/^\/(?:billing|pricing)(?=\/|$)/u, "/settings/subscription")
    .replace(/^\/super-agent(?=\/|$)/u, "/agent");
}

export function motionPath(pathname: string) {
  return pathname === motionMount.mountBase || pathname.startsWith(motionMount.mountBase + "/");
}

export function motionGuestPage(pathname: string, search: string, hash: string) {
  const path = pathname.replace(/\/$/u, "");
  const { mountBase } = motionMount;
  if (path !== mountBase && path !== mountBase + "/assets") return false;
  const query = new URLSearchParams(search);
  return (
    !hash.startsWith("#project/") &&
    ![
      "page",
      "project",
      "session",
      "editor",
      "template",
      "templates",
      "embed",
      "hostChrome",
      "authorizeReturnTo",
    ].some((key) => query.has(key))
  );
}

export function motionExit(mount: MotionMount, to: string, current: string) {
  if (!isInAppPath(to)) return;
  const target = new URL(to, mount.exitOrigin);
  if (target.pathname === "/motion/pricing" || target.pathname === "/motion/billing") {
    target.pathname = mount.mountBase;
    return target.href;
  }
  const alias = aliasPath(target.pathname);
  if (alias) target.pathname = alias;
  else if (motionPath(target.pathname)) return;
  const here = new URL(current, mount.exitOrigin);
  const back = here.searchParams.get("returnTo");
  if (target.pathname === "/" && isInAppPath(back)) {
    const source = new URL(back, mount.exitOrigin);
    if (source.origin === mount.exitOrigin && !motionPath(source.pathname)) {
      target.pathname = source.pathname;
      target.search = source.search;
      target.hash = source.hash;
    }
  }
  here.searchParams.delete("returnTo");
  const deepLink = here.pathname + here.search + here.hash;
  target.searchParams.set(
    "returnTo",
    motionPath(here.pathname) && !aliasPath(here.pathname) && isInAppPath(deepLink)
      ? deepLink
      : mount.mountBase,
  );
  return target.href;
}

export function editorProject(mount: MotionMount, href: string) {
  const url = new URL(href, mount.exitOrigin);
  if (!motionPath(url.pathname)) return;
  const path = url.pathname.slice(mount.mountBase.length).replace(/\/+$/u, "");
  if (path && path !== "/editor" && !/^\/editor\/[^/]+$/u.test(path)) return;
  if (!path && ![null, "editor", "api"].includes(url.searchParams.get("page"))) return;
  const segment = path.startsWith("/editor/") ? path.slice("/editor/".length) : undefined;
  const query = url.searchParams.get("project");
  if (!segment && query !== null) return query;
  const raw = segment ?? /^#project\/([^?]+)/u.exec(url.hash)?.[1];
  if (!raw) return;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
