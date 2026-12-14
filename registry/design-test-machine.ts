import { productApiPrefix } from "../packages/contracts/src/product-binding.ts";
import { GAME_PRODUCT } from "./game-routing.ts";
import { CAMPAIGNS_PATH } from "./campaign-schema.ts";
import { GAME_FIXTURE_MODULE } from "./game-fixture.ts";
import { appReleasePath } from "./motion-delivery.ts";
import { HASHED_ASSET } from "./shell-assets.ts";

export const DESIGN_MACHINE_ORIGIN = "https://apps-test.powerformer.net";
export function designMachineApiPath(resource: string) {
  return productApiPrefix("design") + productApiPrefix(resource);
}
export const DESIGN_MACHINE_FRAME_PREFIX = productApiPrefix("design") + "/__od_frame/";
export const DESIGN_MACHINE_GAME_HEALTH = productApiPrefix(GAME_PRODUCT) + "/healthz";
export const DESIGN_MACHINE_ALLOWLIST_PATH = "/run/od-design-test-machine/allowlist.json";
export type DesignMachineRoute = "shell" | "design" | "motion-entry" | "game-fixture";

const globalReads = new Set([
  "health",
  "version",
  "app-config",
  "agents",
  "projects",
  "skills",
  "design-systems",
  "templates",
  "plugins",
  "integrations/vela/status",
  "amr/models",
  "media/providers/vela/models",
]);
const projectReads = new Set([
  "",
  "files",
  "tabs",
  "conversations",
  "collab/status",
  "share-state",
  "genui",
  "workspace-scope",
  "folders",
]);
const project = /^[\w-]{1,80}$/u;
const scope = /^[\w-]{8,128}$/u;
const revision = /^[a-f0-9]{64}$/u;
const asset =
  /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:js|mjs|css|html|json|wasm|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|webm|mp[34]|wav)$/iu;
const projectFile =
  /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/){0,7}[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:html?|css|txt|md|json|png|jpe?g|webp|gif)$/iu;

function artifactPath(path: string, prefix: string): boolean {
  if (!path.startsWith(prefix)) return false;
  const [version, ...parts] = path.slice(prefix.length).split("/");
  return revision.test(version ?? "") && asset.test(parts.join("/"));
}

function designApi(path: string, method: string, read: boolean, query: URLSearchParams): boolean {
  const prefix = designMachineApiPath("");
  if (!path.startsWith(prefix)) return false;
  const tail = path.slice(prefix.length);
  if (read && globalReads.has(tail)) return true;
  if (tail === "projects") return method === "POST";
  const [root, id, ...parts] = tail.split("/");
  if (root !== "projects" || !project.test(id ?? "")) return false;
  const rest = parts.join("/");
  if (read && projectReads.has(rest)) return true;
  if (
    read &&
    parts[0] === "conversations" &&
    parts.length === 3 &&
    project.test(parts[1] ?? "") &&
    ["messages", "comments"].includes(parts[2] ?? "")
  )
    return true;
  if (read && parts[0] === "raw" && projectFile.test(parts.slice(1).join("/"))) return true;
  if (read && rest === "preview-url")
    return query.size === 1 && projectFile.test(query.get("file") ?? "");
  if (parts[0] === "preview" && scope.test(parts[1] ?? "")) {
    if ((read || method === "OPTIONS") && projectFile.test(parts.slice(2).join("/"))) return true;
    if (method === "POST" && parts.length === 3 && parts[2] === "renew") return true;
  }
  return (
    (method === "DELETE" && !rest) ||
    (method === "PUT" && rest === "tabs") ||
    (method === "POST" && rest === "upload")
  );
}

/** Shared strict request scope for the gateway guard and the secret-bearing browser runner. */
export function designMachineRoute(url: URL, method: string): DesignMachineRoute | undefined {
  if (
    url.origin !== DESIGN_MACHINE_ORIGIN ||
    url.username ||
    url.password ||
    url.href.length > 2048
  )
    return;
  const path = url.pathname;
  if (
    !/^\/[a-zA-Z0-9_./-]*$/u.test(path) ||
    path.includes("//") ||
    path.split("/").some((part) => part === "." || part === ".." || part.endsWith("."))
  )
    return;
  const read = method === "GET" || method === "HEAD";
  if (
    read &&
    (path === "/__od/registry" ||
      path === CAMPAIGNS_PATH ||
      HASHED_ASSET.test(path) ||
      (path.startsWith("/fonts/") && asset.test(path.slice(7))))
  )
    return "shell";
  if (
    read &&
    (path === "/design" ||
      path === "/design/" ||
      path === "/design/projects" ||
      /^\/design\/projects\/[\w-]{1,80}(?:\/conversations\/[\w-]{1,80})?(?:\/files\/[A-Za-z0-9_./-]+)?$/u.test(
        path,
      ) ||
      artifactPath(path, appReleasePath("design")) ||
      artifactPath(path, DESIGN_MACHINE_FRAME_PREFIX))
  )
    return "design";
  if (designApi(path, method, read, url.searchParams)) return "design";
  if (read && path === "/motion/explore") return "motion-entry";
  if (
    read &&
    (path === "/studios/game" ||
      path === GAME_FIXTURE_MODULE ||
      path === DESIGN_MACHINE_GAME_HEALTH)
  )
    return "game-fixture";
}
