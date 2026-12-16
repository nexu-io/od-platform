import config from "./ogsd-public.json" with { type: "json" };
export const ogsdOrigin = config.origin;
export const ogsdBase = config.base;
export const ogsdApi = config.api;
export const ogsdDual = config.dual;

export function dualGamePath(path: string) {
  return /^\/api\/game\/(?:web-publish\/(?:motion|design)\/|account\/billing$)/u.test(path);
}

export function gameStudioPath(path: string) {
  if (!path.startsWith(ogsdBase)) return false;
  try {
    return /^(?:\/explore|\/(?:editor|play)\/[\p{L}\p{M}\p{N}_~ -]+)?\/?$/u.test(
      decodeURIComponent(path.slice(ogsdBase.length)),
    );
  } catch {
    // fail-open: malformed bookmark segments do not identify a mounted page.
    return false;
  }
}
