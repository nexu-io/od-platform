import { randomBytes } from "node:crypto";
import mount from "../../../registry/game-mount.json" with { type: "json" };

const releases = "https://releases.open-design.ai";
const gameSources = [
  `img-src 'self' data: ${releases} https://r.open-design.ai`,
  "media-src 'self' " + releases,
  "font-src 'self' " + releases,
  "frame-src " + mount.fixedPreviewOrigin,
];

export function withGameOrigins(
  policy: string,
  model?: string,
  storage?: string,
  preview?: string,
  gameDocument = true,
) {
  if (preview) policy = policy.replaceAll(mount.fixedPreviewOrigin, preview);
  if (!model && !storage && !preview) return policy;
  const additions = new Map([
    ["connect-src", [model, storage]],
    ["frame-src", [model, preview]],
    ["media-src", gameDocument ? [storage] : []],
  ]);
  return policy
    .split(";")
    .map((directive) => {
      const sources = directive.trim().split(/\s+/u);
      const origins = additions.get(sources[0]?.toLowerCase() ?? "");
      if (!origins?.length) return directive;
      const extra = [...new Set(origins)].filter((origin) => origin && !sources.includes(origin));
      if (!extra.length) return directive;
      return directive.replace(/\s+'none'/giu, "").trimEnd() + " " + extra.join(" ");
    })
    .join(";");
}

export function shellCsp(game = false) {
  const nonce = randomBytes(16).toString("base64");
  const source = `'self' 'nonce-${nonce}'`;
  return {
    attribute: ` nonce="${nonce}"`,
    policy: [
      "default-src 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `script-src ${source}`,
      `style-src ${source}`,
      `style-src-elem ${source}`,
      "style-src-attr 'none'",
      "connect-src 'self'",
      ...(game ? gameSources : ["frame-src 'none'"]),
      "worker-src 'self'",
    ].join("; "),
  };
}
