import { RELEASE_META } from "../../../registry/release.ts";

export function withReleaseMeta(html: string, digest: string | undefined) {
  if (!digest) return html;
  const meta = `<meta name="${RELEASE_META}" content="${digest}">`;
  const endOfHead = /<\/head\s*>/i;
  if (endOfHead.test(html)) return html.replace(endOfHead, (tag) => meta + tag);
  const opening = /^(?:\s*<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i;
  return html.replace(opening, (prefix) => prefix + meta);
}
