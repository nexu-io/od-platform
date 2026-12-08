export const PR_PREVIEW_HOST = "pr-ui.gr-a.powerformer.net";
export const PR_PREVIEW_PATH = "/__od/preview";
export const PR_PREVIEW_COOKIE = "od_pr_preview";
export const PR_PREVIEW_HEADER = "x-od-pr-preview";

export function isPrPreviewHost(url: URL): boolean {
  return url.hostname.replace(/\.$/u, "") === PR_PREVIEW_HOST;
}

export function isPrPreviewPath(path: string): boolean {
  const normalized = path.toLowerCase().replace(/^\/+/u, "/");
  return normalized === PR_PREVIEW_PATH || normalized.startsWith(`${PR_PREVIEW_PATH}/`);
}
