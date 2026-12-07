import { readFile } from "node:fs/promises";
import type { DocumentStartup } from "../../../registry/document-startup.ts";
import type { PublishedRegistry } from "./registry.ts";

const ROOT = '<div id="root"></div>';
const PRELOAD_PATH = /^\/assets\/[\w-]+\.m?js$/;

async function readDocumentStartup(asset: string | undefined) {
  if (!asset) return;
  try {
    return JSON.parse(await readFile(asset, "utf8")) as DocumentStartup;
  } catch {
    // fail-open: the shell can mount the product without optional build-time startup metadata.
    return undefined;
  }
}

export async function renderDocument(
  html: string,
  registry: PublishedRegistry,
  product: string | undefined,
  asset: string | undefined,
) {
  if (!html.includes(ROOT) || !html.includes("</head>")) return;
  const payload = JSON.stringify(registry).replaceAll("<", "\\u003c");
  const settings = `<script type="application/json" id="od-public-registry">${payload}</script>`;
  const start = product ? (await readDocumentStartup(asset))?.[product] : undefined;
  const preload = Array.isArray(start?.preload)
    ? start.preload.filter((path) => typeof path === "string" && PRELOAD_PATH.test(path))
    : [];
  const links = preload.map((href) => `<link rel="modulepreload" href="${href}" crossorigin>`);
  const loading = start?.loading;
  let css = "";
  if (
    product &&
    loading?.version === "1" &&
    typeof loading.html === "string" &&
    typeof loading.css === "string"
  ) {
    css = `<style data-od-host data-od-startup-style>${loading.css}</style>`;
    const shell = `<div data-od-startup="${product}" role="status">${loading.html}</div>`;
    html = html.replace(ROOT, () => `<div id="root">${shell}</div>`);
  }
  return {
    html: html.replace("</head>", () => `${settings}${links.join("")}${css}</head>`),
    preload,
  };
}
