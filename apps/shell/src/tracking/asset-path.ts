export function assetPath(filename: string | undefined, origin: string): string | undefined {
  if (!filename || !URL.canParse(filename, origin)) return;
  const url = new URL(filename, origin);
  if (
    url.origin === origin &&
    /^(?:\/assets\/|\/__od\/[a-z][a-z0-9-]*\/[a-f0-9]{64}\/)(?:[A-Za-z0-9_-][\w.-]*\/)*[A-Za-z0-9._-]+\.[cm]?js$/u.test(
      url.pathname,
    )
  ) {
    return `${url.origin}${url.pathname}`;
  }
}
