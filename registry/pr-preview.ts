export const PR_PREVIEW_HOST = "pr-ui.gr-a.powerformer.net";
export const PR_PREVIEW_PATH = "/__od/preview";

export function isPrPreviewHost(url: URL): boolean {
  return url.hostname.replace(/\.$/u, "") === PR_PREVIEW_HOST;
}
