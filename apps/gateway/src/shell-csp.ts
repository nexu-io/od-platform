import motion from "../../../registry/motion-csp.json" with { type: "json" };
import { overlayOrigin } from "../../../registry/ogsd-game.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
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
  { selfFrame = false, mediaStorage = true }: { selfFrame?: boolean; mediaStorage?: boolean } = {},
) {
  if (preview) policy = policy.replaceAll(mount.fixedPreviewOrigin, preview);
  if (!model && !storage && !preview && !selfFrame) return policy;
  if (selfFrame && !/(?:^|;)\s*frame-src(?:\s|;|$)/iu.test(policy)) policy += "; frame-src 'self'";
  if (selfFrame && model && !/(?:^|;)\s*connect-src(?:\s|;|$)/iu.test(policy))
    policy += "; connect-src 'self'";
  const additions = new Map([
    ["connect-src", [model, storage]],
    ["frame-src", [selfFrame ? "'self'" : undefined, model, preview]],
    ["media-src", mediaStorage ? [storage] : []],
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

const { guideFiles, guideScriptHashes, guideStyleHash } = motion;
const guideScripts = [
  ...motion.guideScriptFiles.map((file) => guideFiles + file),
  ...guideScriptHashes.map((hash) => `'sha256-${hash}'`),
].join(" ");

function motionSources(source: string, identity: string) {
  return [
    `base-uri ${guideFiles}`,
    `script-src-elem ${source} ${guideScripts}`,
    `style-src-elem ${source} ${guideFiles} 'sha256-${guideStyleHash}'`,
    "style-src-attr 'unsafe-inline'",
    `connect-src 'self' ${guideFiles} ${motion.events} ${motion.repository}`,
    `img-src 'self' data: ${guideFiles}`,
    `media-src 'self' ${guideFiles}`,
    `frame-src 'self' blob: ${identity} ${guideFiles}`,
  ];
}

export function shellCsp(game = false, motionOrigin?: string) {
  const nonce = randomBytes(16).toString("base64");
  const source = `'self' 'nonce-${nonce}'`;
  const identity =
    motionOrigin === overlayOrigin
      ? motion.testIdentity
      : motionOrigin === productionOrigin
        ? motion.productionIdentity
        : undefined;
  const sources =
    identity && !game
      ? motionSources(source, identity)
      : [
          "base-uri 'none'",
          `style-src-elem ${source}`,
          "style-src-attr 'none'",
          "connect-src 'self'",
          ...(game ? gameSources : ["frame-src 'none'"]),
        ];
  return {
    attribute: ` nonce="${nonce}"`,
    policy: [
      "default-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `script-src ${source}`,
      `style-src ${source}`,
      ...sources,
      "worker-src 'self'",
    ].join("; "),
  };
}
