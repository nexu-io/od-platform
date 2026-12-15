import { isInAppPath } from "@opendesignai/contracts";
import { motionMount, type MotionMount } from "../../../../registry/shell-mount.ts";

const aliases =
  /^\/motion\/(explore|community|settings|studios\/game|game|design|agent|super-agent|pricing|billing)(?=\/|$)/u;

function aliasPath(pathname: string) {
  if (!aliases.test(pathname)) return;
  return pathname
    .slice(motionMount.mountBase.length)
    .replace(/^\/community(?=\/|$)/u, "/explore/community")
    .replace(/^\/billing(?=\/|$)/u, "/settings/subscription")
    .replace(/^\/super-agent(?=\/|$)/u, "/agent");
}

export function motionPath(pathname: string) {
  return pathname === motionMount.mountBase || pathname.startsWith(motionMount.mountBase + "/");
}

export function motionExit(mount: MotionMount, to: string, current: string) {
  if (!isInAppPath(to)) return;
  const target = new URL(to, mount.exitOrigin);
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
