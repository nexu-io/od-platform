import { expect, it } from "vitest";
import { classifyClient } from "./client-classifier.ts";

const browser = {
  "user-agent": "Mozilla/5.0 Chromium/140.0 Chrome/140.0 Safari/537.36",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  accept: "text/html",
};

it.each([
  ["/motion/explore", "motion_web", browser, "browser_likely", "heuristic"],
  [
    "/api/motion/project",
    "motion_api",
    {
      ...browser,
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "empty",
    },
    "browser_likely",
    "heuristic",
  ],
  [
    "/motion/explore",
    "motion_web",
    { ...browser, "user-agent": `${browser["user-agent"]} (compatible; Googlebot/2.1)` },
    "known_bot",
    "heuristic",
  ],
  ["/healthz", "shell", { "user-agent": "ELB-HealthChecker/2.0" }, "monitor", "heuristic"],
  ["/readyz", "shell", { "user-agent": "kube-probe/1.32.3" }, "monitor", "heuristic"],
  ["/motion/explore", "motion_web", { "user-agent": "kube-probe/1.32.3" }, "unknown", "unknown"],
  ["/mcp", "mcp", { "user-agent": "OpenDesign-MCP/1.0" }, "mcp", "heuristic"],
  ["/mcp/", "mcp", {}, "mcp", "heuristic"],
  ["/healthz", "shell", { "x-od-client-type": "monitor" }, "unknown", "declared"],
  ["/motion/explore", "motion_web", { "user-agent": browser["user-agent"] }, "unknown", "unknown"],
  ["/api/motion/project", "motion_api", { "user-agent": "OpenDesign-CLI/1.0" }, "cli", "heuristic"],
  [
    "/api/motion/project",
    "motion_api",
    { "user-agent": "OpenDesign-Skill/1.0" },
    "skill",
    "heuristic",
  ],
  ["/api/motion/project", "motion_api", { "user-agent": "curl/8.0" }, "api_other", "heuristic"],
  ["/motion/explore", "motion_web", { "x-od-client-type": "cli" }, "unknown", "declared"],
  [
    "/motion/explore",
    "motion_web",
    { "x-od-client-type": "FAKE_PRIVATE_ID" },
    "unknown",
    "declared",
  ],
] as const)(
  "classifies %s from route/signature, not claims",
  (path, group, headers, client_type, client_evidence) => {
    const fields: Record<string, string> = headers;
    const result = classifyClient(path, group, (name) => fields[name]);
    expect(result).toMatchObject({
      classifier_version: 1,
      client_type,
      client_evidence,
      classification_conflict: false,
    });
    expect(JSON.stringify(result)).not.toContain("FAKE_PRIVATE_ID");
  },
);

it("retains conflict and bounded claims without upgrading evidence", () => {
  const headers: Record<string, string> = {
    "user-agent": "curl/8.0",
    "x-od-client-type": "skill",
    "x-od-client-family": "FAKE_PRIVATE_ID",
  };
  expect(classifyClient("/api/motion", "motion_api", (name) => headers[name])).toMatchObject({
    client_type: "api_other",
    client_evidence: "heuristic",
    client_claimed: "skill",
    client_family_claimed: "other",
    classification_conflict: true,
  });
  expect(classifyClient("/mcp", "mcp", (name) => headers[name])).toMatchObject({
    client_type: "mcp",
    client_claimed: "skill",
    client_evidence: "heuristic",
    classification_conflict: true,
  });
});
