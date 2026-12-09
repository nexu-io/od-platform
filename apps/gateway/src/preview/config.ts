import { readFile } from "node:fs/promises";
import { createPublicKey } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import type { readPreviewSettings } from "../env.ts";
import { accessVerifier } from "./access.ts";
import { positiveInteger } from "./model.ts";
import { createPreviewService } from "./service.ts";
import { githubPreviewSource } from "./source.ts";
import { filePreviewStore, s3PreviewStore } from "./store.ts";

export async function loadPreview(settings: ReturnType<typeof readPreviewSettings>) {
  if (!settings) return;
  const raw: unknown = JSON.parse(await readFile(settings.path, "utf8"));
  if (
    !isRecord(raw) ||
    typeof raw.domain !== "string" ||
    typeof raw.accessIssuer !== "string" ||
    typeof raw.publicKeyPath !== "string" ||
    typeof raw.controlTokenPath !== "string" ||
    typeof raw.githubTokenPath !== "string" ||
    !Array.isArray(raw.sources) ||
    !Array.isArray(raw.reservedAudiences) ||
    !raw.reservedAudiences.every((value) => typeof value === "string") ||
    !isRecord(raw.store)
  )
    throw new Error("Invalid preview configuration");
  const sources = raw.sources.map((item: unknown) => {
    if (
      !isRecord(item) ||
      typeof item.repo !== "string" ||
      typeof item.app !== "string" ||
      typeof item.hostLabel !== "string" ||
      !positiveInteger(item.workflowId)
    )
      throw new Error("Invalid preview source configuration");
    return {
      repo: item.repo,
      app: item.app,
      hostLabel: item.hostLabel,
      workflowId: item.workflowId,
    };
  });
  const publicKey = await readFile(raw.publicKeyPath, "utf8");
  if (createPublicKey(publicKey).asymmetricKeyType !== "ed25519")
    throw new Error("Invalid preview publisher key");
  const store = raw.store;
  const objects =
    typeof store.directory === "string" && store.type === "file"
      ? filePreviewStore(store.directory)
      : undefined;
  const clock = Date.now;
  const remote = () => {
    const bucket = typeof store.bucket === "string" ? store.bucket.trim() : "";
    const region = typeof store.region === "string" ? store.region.trim() : "";
    if (
      store.type !== "s3" ||
      !bucket ||
      !region ||
      !settings.roleArn ||
      !settings.webIdentityTokenFile
    ) {
      throw new Error("Preview S3 requires a dedicated bucket and IRSA");
    }
    if (bucket === settings.archiveBucket)
      throw new Error("Preview bucket must differ from the stable asset archive");
    const requestHandler = {
      connectionTimeout: 1_000,
      requestTimeout: 10_000,
      throwOnRequestTimeout: true,
    };
    const client = new S3Client({
      region,
      credentials: fromTokenFile({
        roleArn: settings.roleArn,
        webIdentityTokenFile: settings.webIdentityTokenFile,
        clientConfig: { region, maxAttempts: 1, requestHandler },
      }),
      maxAttempts: 1,
      requestHandler,
    });
    return s3PreviewStore(client, bucket);
  };
  return createPreviewService({
    environment: settings.deployment,
    domain: raw.domain,
    sources,
    reservedAudiences: raw.reservedAudiences,
    publicKey,
    controlToken: (await readFile(raw.controlTokenPath, "utf8")).trim(),
    store: objects ?? remote(),
    source: githubPreviewSource(raw.githubTokenPath, fetch),
    access: accessVerifier(raw.accessIssuer, fetch, clock),
    clock,
  });
}

export function startPreviewCleanup(preview: ReturnType<typeof createPreviewService>) {
  let cleaning = false;
  async function sweep() {
    if (cleaning) return;
    cleaning = true;
    try {
      await preview.sweep();
    } catch {
      console.warn("Preview cleanup unavailable");
    } finally {
      cleaning = false;
    }
  }
  void sweep();
  setInterval(() => {
    void sweep();
  }, 60_000).unref();
}
