import { generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import { imageRollout, production } from "../../registry/production-release.ts";
import services from "../../registry/production-services.json" with { type: "json" };
import type { GatewayOptions } from "../../apps/gateway/src/app.ts";
import { initialPointer } from "../../apps/gateway/src/pointers/model.ts";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import { artifact, body, documentHost, writeJson, payload } from "./motion-release-fixture.ts";
export const image = "sha256:" + "a".repeat(64);

export const registry = {
  motionDelivery: "import-map" as const,
  appDelivery: ["game"],
  products: ["motion", "game"].map((name) => ({ name, serviceUrl: "http://" + name + ".example" })),
};

const keys = new Map(["game", "motion"].map((app) => [app, generateKeyPairSync("ed25519")]));
export async function key(app: string) {
  return keys.get(app)!.publicKey.export({ format: "pem", type: "spki" }).toString();
}
export async function build(
  root: string,
  app: string,
  hostFingerprint: string,
  source = body.source,
  title = body.manifest.title,
  module?: string,
) {
  const nav = [
    { path: "/", label: "Home" },
    { path: "/editor", label: "Editor" },
    { path: "/explore", label: "Explore" },
  ];
  const metadata = {
    ...body,
    source,
    manifest: {
      ...body.manifest,
      name: app,
      title,
      ...(module && { od: { ...body.manifest.od, app: { ...body.manifest.od.app, nav } } }),
    },
    ...(module && { files: { ...body.files, "App.js": digest(module) } }),
    environment: "prod",
    hostFingerprint,
  };
  const { version, artifactDir } = await artifact(root, metadata, module ?? payload);
  const release = { ...metadata, version };
  const signature = sign(
    null,
    Buffer.from("od-platform:prod:" + app + ":" + version),
    keys.get(app)!.privateKey,
  ).toString("base64");
  const envelope = { release, signature };
  await writeJson(join(artifactDir, "release.json"), envelope);
  return { version, artifactDir, envelope };
}

export async function deliveryFixture(root: string, bad?: string, module?: string) {
  const fingerprint = await documentHost(root);
  const objects = new Map<string, string>();
  async function reader(app: string) {
    const { version, envelope } = await build(
      root,
      app,
      fingerprint,
      undefined,
      module ? app : undefined,
      module,
    );
    const base = "/" + production.prefix + app + "/" + version + "/";
    if (module) {
      objects.set(base + "files/App.js", module);
      objects.set(base + "files/app.css", "");
      objects.set(base + "files/route.css", "");
    }
    objects.set(
      base + "release.json",
      JSON.stringify(
        app === bad ? { ...envelope, signature: Buffer.alloc(64).toString("base64") } : envelope,
      ),
    );
    const pointer = {
      ...initialPointer({ environment: "prod", app }),
      generation: 2,
      approval: "approved",
      stable: digest("previous"),
      emergencyFallback: digest("previous"),
      candidate: version,
      rolloutId: imageRollout(image),
      hostFingerprint: [fingerprint],
      weight: 100,
    };
    return { version, pointer, read: async () => pointer };
  }
  const motion = await reader("motion");
  const game = await reader("game");
  const options: GatewayOptions = {
    registry,
    deployment: "prod",
    releaseId: image,
    shellDir: root,
    productionKeys: key,
    motionPointer: motion.read,
    appPointers: new Map([["game", game.read]]),
    appArchive: async (_, path) => {
      const text = objects.get(path);
      return text !== undefined
        ? new Response(text, {
            headers: {
              "Content-Length": String(Buffer.byteLength(text)),
              ...(module && {
                "Content-Type": path.endsWith(".js")
                  ? "text/javascript"
                  : path.endsWith(".css")
                    ? "text/css"
                    : "application/json",
                "Cache-Control": "public, max-age=31536000, immutable",
              }),
              "x-amz-checksum-sha256": Buffer.from(digest(text), "hex").toString("base64"),
            },
          })
        : new Response(null, { status: 404 });
    },
  };
  const mounted = {
    ...options,
    registry: {
      ...registry,
      products: [
        { name: "motion", serviceUrl: services.motion },
        { name: "game", serviceUrl: services.service },
      ],
    },
  };
  return { options, mounted, motion, game, fingerprint, objects };
}
