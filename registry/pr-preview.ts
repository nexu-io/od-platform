export const PR_PREVIEW_HOST = "pr-ui.gr-a.powerformer.net";
export const PR_PREVIEW_PATH = "/__od/preview";
export const PR_PREVIEW_COOKIE = "od_pr_preview";
export const PR_PREVIEW_HEADER = "x-od-pr-preview";

export function isPrPreviewHost(url: URL): boolean {
  const hostname = url.hostname.replace(/\.$/u, "");
  return (
    hostname === PR_PREVIEW_HOST ||
    /^od-pr-[a-z0-9-]+\.(?:[a-z0-9-]+\.)*powerformer\.net$/u.test(hostname)
  );
}

export function isPrPreviewPath(path: string): boolean {
  const normalized = path.toLowerCase().replace(/^\/+/u, "/");
  return normalized === PR_PREVIEW_PATH || normalized.startsWith(`${PR_PREVIEW_PATH}/`);
}
