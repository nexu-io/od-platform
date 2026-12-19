import {
  studioMotion,
  studioHref,
  studioRoot,
  within,
  studioApi,
} from "../../../../registry/studio.ts";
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

export function motionPath(pathname: string, mount: Pick<MotionMount, "mountBase"> = motionMount) {
  return within(pathname, mount.mountBase);
}

export function motionGuestPage(
  { pathname, search, hash }: Pick<URL, "pathname" | "search" | "hash">,
  studio = true,
) {
  const path = pathname.replace(/\/$/u, "");
  const { mountBase } = studio ? studioMotion : motionMount;
  if (path !== mountBase && path !== mountBase + "/assets") return false;
  const query = new URLSearchParams(search);
  const templates = query.getAll("templates");
  const library = studio && path === mountBase && templates.length === 1 && templates[0] === "1";
  if (!library && templates.length) return false;
  const cards = query.getAll("template");
  if (
    cards.length &&
    (!library || cards.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(cards[0]!))
  )
    return false;
  return (
    !hash.startsWith("#project/") &&
    !["page", "project", "session", "editor", "embed", "hostChrome", "authorizeReturnTo"].some(
      (key) => query.has(key),
    )
  );
}

export function motionExit(mount: MotionMount, to: string, current: string) {
  if (!isInAppPath(to)) return;
  const target = new URL(mount.studio ? studioHref(to) : to, mount.exitOrigin);
  if (target.pathname === "/motion/pricing" || target.pathname === "/motion/billing") {
    target.pathname = mount.mountBase;
    return target.href;
  }
  const alias = !mount.studio && aliasPath(target.pathname);
  if (alias) target.pathname = alias;
  else if (motionPath(target.pathname, mount)) return;
  const here = new URL(current, mount.exitOrigin);
  const back = here.searchParams.get("returnTo");
  const home = mount.studio ? studioRoot + "/" : "/";
  if (target.pathname === home && isInAppPath(back)) {
    const source = new URL(mount.studio ? studioHref(back) : back, mount.exitOrigin);
    if (
      source.origin === mount.exitOrigin &&
      !motionPath(source.pathname, mount) &&
      (!mount.studio ||
        (within(source.pathname, studioRoot) &&
          !within(source.pathname, studioApi) &&
          !/%(?:2e|2f|5c|25|00|0a|0d)/iu.test(source.pathname)))
    ) {
      target.pathname = source.pathname;
      target.search = source.search;
      target.hash = source.hash;
    }
  }
  here.searchParams.delete("returnTo");
  const deepLink = here.pathname + here.search + here.hash;
  target.searchParams.set(
    "returnTo",
    motionPath(here.pathname, mount) && !aliasPath(here.pathname) && isInAppPath(deepLink)
      ? deepLink
      : mount.mountBase + (mount.studio ? "/" : ""),
  );
  return target.href;
}

export function editorProject(mount: MotionMount, href: string) {
  const url = new URL(href, mount.exitOrigin);
  if (!motionPath(url.pathname, mount)) return;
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
