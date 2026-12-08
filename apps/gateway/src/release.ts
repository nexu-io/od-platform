import { RELEASE_META } from "../../../registry/release.ts";

export function withReleaseMeta(html: string, digest: string | undefined) {
  if (!digest) return html;
  return html.replace("</head>", `<meta name="${RELEASE_META}" content="${digest}"></head>`);
}
