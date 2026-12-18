import productionServices from "../../../registry/production-services.json" with { type: "json" };
import { studioMotion, within } from "../../../registry/studio.ts";
import { productionPreview } from "../../../registry/production-site.ts";
import type { ProductionSite } from "./production-route.ts";
import { testServices } from "./rehearsal.ts";

const identity = {
  prod: "https://amr-api.open-design.ai",
  test: "https://vela-api.powerformer.net",
};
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
  const provider = identity[test ? "test" : "prod"];
  const viewer = test?.motionPreview ?? productionPreview;
  const storage = (test ?? productionServices).motionStorage;
  function approved(url: URL, path: string, motion: boolean) {
    if (motion && within(path, studioMotion.serviceBase))
      path = path.slice(studioMotion.serviceBase.length);
    if (path === "/auth/login") return url.origin === provider && authorization.has(url.pathname);
    if (!motion) return false;
    if (path === "/auth/upgrade-handoff")
      return url.origin === provider && url.pathname === "/api/auth/one-tap/handoff";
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
      if (internal.has(url.origin)) return url;
      if (
        method === "GET" &&
        response.status === 302 &&
        location.startsWith(url.origin + "/") &&
        approved(url, path, motion)
      )
        return true;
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
