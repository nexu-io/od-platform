import registry from "./registry.json" with { type: "json" };

export const mockOrigin = registry.products[0]!.serviceUrl;

const product = registry.services.product;
const studioPath = (resource: string) => ["", "api", resource].join("/");

export const motionPaths = {
  ready: studioPath("health/ready"),
  missing: studioPath("rehearsal-nonexistent"),
  account: `${product}/account/summary`,
  integration: `${product}/account/integration`,
  phaseCall: `${product}/phase1/call`,
  tracking: `${product}/tracking`,
  projects: `${product}/projects`,
  previewOpen: `${product}/preview/open`,
  models: `${product}/models`,
  templateCatalog: `${product}/template-catalog`,
  status: `${product}/project/status`,
  runtime: studioPath("motion/runtime-config"),
  fonts: studioPath("fonts"),
  ffmpeg: studioPath("environment/ffmpeg"),
  events: studioPath("events"),
  project: (id: string) => studioPath(`projects/${encodeURIComponent(id)}`),
  previewToken: (id: string) => studioPath(`projects/${encodeURIComponent(id)}/preview-token`),
  render: (id: string) => studioPath(`render/${encodeURIComponent(id)}`),
};
