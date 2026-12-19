import productionServices from "../../../registry/production-services.json" with { type: "json" };
import { studioMotion, within } from "../../../registry/studio.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
import type { ProductionSite } from "./production-route.ts";
import { templateMedia } from "./lane-session.ts";
import { testServices } from "./rehearsal.ts";
import redirects from "../../../registry/studio-redirect.json" with { type: "json" };

export const gameUpgrade = "/auth/upgrade-handoff";
export const gameSync = "/auth/amr-session/sync";
export const gameComplete = "/auth/amr-session/complete";
const handoff = "/api/auth/one-tap/handoff";
const authorization = new Set(["/oauth/authorize", "/api/auth/oauth2/authorize"]);
const projectPreview = /^\/api\/projects\/[^/]+\/preview(?:\/(.*))?$/u;
const media = [
  /^\/motion-api\/project-archives\/[^/]+\/file$/u,
  /^\/motion-api\/assets\/[^/]+\/versions\/[^/]+\/(?:file|thumbnail)$/u,
  /^\/(?:motion-)?api\/(?:templates\/[^/]+\/(?:poster|preview|source\/.+)|template-source\/[^/]+\/.+)$/u,
  /^\/(?:motion-)?api\/projects\/[^/]+\/renders\/file\/[^/]+$/u,
  /^\/(?:motion-api\/(?:exports|render)|api\/render)\/[^/]+\/(?:download|view)$/u,
  /^\/api\/projects\/[^/]+\/(?:thumbnail|(?:sprite-sheet\/\d+|image-thumbnail|thumbnail)\/.+)$/u,
];

export function studioRedirects(site: ProductionSite, origin: URL, internal: Set<string>) {
  const test = site.test ? testServices(site.testTarget) : undefined;
  const provider = redirects[test ? (site.testTarget ?? "cover") : "prod"].amrApiOrigin;
  const viewer = test?.motionPreview ?? "https://preview.open-design.ai";
  const storage = (test ?? productionServices).motionStorage;
  const legacy = test?.origin ?? productionOrigin;
  function approved(url: URL, path: string, motion: boolean, method: string) {
    if (motion && within(path, studioMotion.serviceBase))
      path = path.slice(studioMotion.serviceBase.length);
    if (method === "HEAD") return motion && templateMedia.test(path) && url.origin === storage;
    if (method !== "GET") return false;
    if (path === "/auth/login") return url.origin === provider && authorization.has(url.pathname);
    if (!motion) return false;
    if (path === "/auth/upgrade-handoff")
      return url.origin === provider && url.pathname === handoff;
    const preview = projectPreview.exec(path);
    if (preview) {
      const file = preview[1];
      if (!file || file.startsWith("comp/")) return url.origin === viewer && url.pathname === path;
      // Hono also routes bare "comp" to the document handler, but isolation requires "comp/".
      return file !== "comp" && url.origin === storage;
    }
    return url.origin === storage && media.some((pattern) => pattern.test(path));
  }

  return (response: Response, method: string, path: string, motion: boolean) => {
    const location = response.headers.get("location");
    if (!location) return true;
    const url = URL.parse(location, new URL(path, origin));
    if (
      url &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !location.startsWith("//") &&
      !location.includes("\\") &&
      !url.pathname.startsWith("//")
    ) {
      const found = method === "GET" && response.status === 302;
      if (!motion && path === "/auth/legacy-handoff/start") {
        if (
          found &&
          location.startsWith(legacy + "/auth/legacy-handoff?") &&
          url.origin === legacy &&
          url.pathname === "/auth/legacy-handoff" &&
          !location.includes("#")
        )
          return true;
      } else if (!motion && (path === gameSync || path === gameUpgrade)) {
        if (
          found &&
          path === gameSync &&
          internal.has(url.origin) &&
          url.pathname === gameComplete &&
          /^\?result=[a-z_]+$/u.test(url.search) &&
          !url.hash
        )
          return url;
        if (
          found &&
          (path === gameSync || site.testTarget === "sm") &&
          url.origin === provider &&
          url.protocol === "https:" &&
          location === provider + handoff + url.search &&
          /^\?ticket=[^&#?\s]+$/u.test(url.search)
        )
          return true;
      } else if (motion || path !== gameComplete) {
        if (internal.has(url.origin)) return url;
        if (
          response.status === 302 &&
          location.startsWith(url.origin + "/") &&
          approved(url, path, motion, method)
        )
          return true;
      }
    }
    console.warn(
      JSON.stringify({
        event: "studio_redirect_rejected",
        environment: test ? "test" : "prod",
        motion,
      }),
    );
    return false;
  };
}
