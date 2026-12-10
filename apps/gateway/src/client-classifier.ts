type ClientType =
  | "browser_likely"
  | "known_bot"
  | "monitor"
  | "mcp"
  | "cli"
  | "skill"
  | "api_other"
  | "unknown";
type Claimed = "none" | "other" | ClientType;
type EvidenceDetail =
  | "monitor_signature"
  | "mcp_endpoint"
  | "cli_signature"
  | "skill_signature"
  | "crawler_signature"
  | "browser_metadata"
  | "api_route_program_ua"
  | "insufficient";

const claimTypes = new Map<string, Claimed>([
  ["browser", "browser_likely"],
  ["browser_likely", "browser_likely"],
  ["monitor", "monitor"],
  ["bot", "known_bot"],
  ["known_bot", "known_bot"],
  ["mcp", "mcp"],
  ["cli", "cli"],
  ["skill", "skill"],
  ["api", "api_other"],
  ["api_other", "api_other"],
  ["unknown", "unknown"],
]);
const probes = /^(?:ELB-HealthChecker\/2\.0|kube-probe\/\d+\.\d+(?:\.\d+)?\+?)$/iu;
const crawlers =
  /\b(?:Googlebot|bingbot|DuckDuckBot|YandexBot|Baiduspider|Applebot|facebookexternalhit|Twitterbot|AhrefsBot|SemrushBot)\b/iu;
const cli = /^OpenDesign-CLI\/\d+\.\d+(?:\.\d+)?(?:\s|$)/u;
const skill = /^OpenDesign-Skill\/\d+\.\d+(?:\.\d+)?(?:\s|$)/u;
const program = /^(?:curl|wget|python-requests|Go-http-client|OpenDesign-MCP|undici|node)\b/iu;
const browserUa = /^Mozilla\/5\.0\b.*\b(?:Chrome|Firefox|Safari|Edg)\//u;
const fetchModes = new Set(["cors", "same-origin", "no-cors", "navigate"]);
const fetchSites = new Set(["same-origin", "same-site"]);
const fetchDestinations = new Set([
  "",
  "empty",
  "document",
  "iframe",
  "script",
  "style",
  "image",
  "font",
  "worker",
  "audio",
  "video",
  "manifest",
]);
const apiGroups = new Set(["motion_api", "product_api", "auth", "oauth"]);

export function classifyClient(
  path: string,
  routeGroup: string,
  header: (name: string) => string | undefined,
) {
  const ua = header("user-agent") ?? "";
  const rawClaim = header("x-od-client-type");
  const claimed =
    rawClaim === undefined ? "none" : (claimTypes.get(rawClaim.trim().toLowerCase()) ?? "other");
  const rawFamily = header("x-od-client-family");
  const claimedFamily =
    rawFamily === undefined
      ? "none"
      : rawFamily.trim().toLowerCase() === "opendesign"
        ? "opendesign"
        : "other";
  const mode = header("sec-fetch-mode") ?? "";
  const dest = header("sec-fetch-dest") ?? "";
  const site = header("sec-fetch-site") ?? "";
  const crawler = crawlers.test(ua);
  const browser =
    !crawler &&
    browserUa.test(ua) &&
    ((mode === "navigate" &&
      dest === "document" &&
      (header("accept") ?? "").includes("text/html")) ||
      (fetchSites.has(site) && fetchModes.has(mode) && fetchDestinations.has(dest)));
  const api = apiGroups.has(routeGroup);
  const evidence: [ClientType, EvidenceDetail][] = [];
  if ((path === "/healthz" || path === "/readyz") && probes.test(ua))
    evidence.push(["monitor", "monitor_signature"]);
  if (path === "/mcp" || path === "/mcp/") evidence.push(["mcp", "mcp_endpoint"]);
  if (api && cli.test(ua)) evidence.push(["cli", "cli_signature"]);
  if (api && skill.test(ua)) evidence.push(["skill", "skill_signature"]);
  if (crawler) evidence.push(["known_bot", "crawler_signature"]);
  if (browser) evidence.push(["browser_likely", "browser_metadata"]);
  if (!evidence.length && api && program.test(ua))
    evidence.push(["api_other", "api_route_program_ua"]);
  const [client_type, client_evidence_detail] = evidence[0] ?? ["unknown", "insufficient"];
  return {
    classifier_version: 1,
    client_type,
    client_evidence:
      client_type === "unknown"
        ? claimed === "none" && claimedFamily === "none"
          ? "unknown"
          : "declared"
        : "heuristic",
    client_evidence_detail,
    client_claimed: claimed,
    client_family_claimed: claimedFamily,
    classification_conflict:
      evidence.length > 1 ||
      (claimed !== "none" &&
        claimed !== "other" &&
        claimed !== client_type &&
        client_type !== "unknown"),
  };
}
