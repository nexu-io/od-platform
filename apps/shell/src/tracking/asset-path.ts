import {
  isReleaseFile,
  isReleaseVersion,
  motionReleaseBase,
} from "../../../../registry/motion-delivery.ts";

function releaseAsset(path: string) {
  const match = /^\/__od\/(?:releases\/)?([a-z][a-z0-9-]{0,63})\/([^/]+)\/(.+)$/u.exec(path);
  if (!match) return false;
  const [, app, version, file] = match;
  return (
    isReleaseVersion(version) &&
    isReleaseFile(file) &&
    /\.[cm]?js$/u.test(file) &&
    path === motionReleaseBase(version, app) + file
  );
}

export function assetPath(filename: string | undefined, origin: string): string | undefined {
  if (!filename || !URL.canParse(filename, origin)) return;
  const url = new URL(filename, origin);
  if (url.origin !== origin) return;
  if (/^\/assets\/[A-Za-z0-9._-]+\.[cm]?js$/u.test(url.pathname) || releaseAsset(url.pathname)) {
    return `${url.origin}${url.pathname}`;
  }
}
