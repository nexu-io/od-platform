import { randomBytes } from "node:crypto";

export function shellCsp() {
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
      "frame-src 'none'",
      "worker-src 'self'",
    ].join("; "),
  };
}
