import { randomBytes } from "node:crypto";
import mount from "../../../registry/game-mount.json" with { type: "json" };

const releases = "https://releases.open-design.ai";
const gameSources = [
  "img-src 'self' data: " + releases,
  "media-src 'self' " + releases,
  "font-src 'self' " + releases,
  "frame-src " + mount.fixedPreviewOrigin,
];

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
