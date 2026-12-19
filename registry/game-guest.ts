const publicReads = new Set([
  "/cloud-api/games",
  "/cloud-api/games/external-feed",
  "/cloud-api/games/runtime-config",
  "/cloud-api/games/market-trends",
  "/cloud-api/games/trend-board",
  "/cloud-api/games/community-feed",
  "/cloud-api/games/search",
  "/cloud-api/games/interactions",
  "/cloud-api/agent-runtimes",
]);

function publicTemplate(target: string, query: URLSearchParams) {
  if (!/^\/cloud-api\/games\/[\w~-]+\/(?:card|preview-url)$/u.test(target)) return false;
  const pin = query.get("templatePublicationId");
  if (pin !== null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(pin)) return false;
  const card = target.endsWith("/card");
  const allowed = card
    ? ["templatePublicationId", "details"]
    : ["templatePublicationId", "kind", "warm", "rev", "revision"];
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) return false;
  }
  if (card) return !query.has("details") || query.get("details") === "play";
  return query.get("kind") === "template" || (pin !== null && !query.has("kind"));
}

export function publicGameRequest(method: string, target: string, query: URLSearchParams) {
  return method === "GET"
    ? publicReads.has(target) || publicTemplate(target, query)
    : method === "POST" &&
        (target === "/cloud-api/games/random-trial" ||
          /^\/cloud-api\/games\/[\w~-]+\/play$/u.test(target));
}
