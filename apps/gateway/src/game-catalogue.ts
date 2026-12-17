export const GAME_CATALOGUE_ROUTE = "/cloud-api/games/*";

export function isFixedCatalogueRead(method: string | undefined, path: string) {
  return (
    (method === "GET" || method === "HEAD") &&
    (path === "/cloud-api/games" || path === "/cloud-api/games/external-feed")
  );
}

export function isGameCatalogueRead(method: string | undefined, path: string) {
  return (
    method === "GET" && /^\/cloud-api\/games(?:\/external-feed|\/[\w-]+\/preview-url)?$/u.test(path)
  );
}
