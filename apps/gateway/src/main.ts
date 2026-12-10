import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { dynamoCurrentReader } from "./pointers/dynamo.ts";
import { readAssetArchive } from "./asset-archive.ts";
import { createGateway } from "./app.ts";
import { createTestFeatureDecision, type TestFeatureInputs } from "./feature-decision.ts";
import { featureSnapshotReader, motionFeatureIdentity } from "./feature-runtime.ts";
import {
  appStore,
  campaignsPath,
  deployment,
  motionStore,
  readPort,
  readMetricsPort,
  readFeatureSettings,
  readVisitorConsentSettings,
  readPointerSettings,
  readAppArchivePrefix,
  readPreviewSettings,
  readReleaseId,
  readShellHeaders,
  readShutdownTimeout,
  registryPath,
  shellDir,
} from "./env.ts";
import { loadPreview, startPreviewCleanup } from "./preview/config.ts";
import { parseRegistry } from "./registry.ts";
import { finishPendingRequests, observeRequest } from "./request-observation.ts";
import { GatewayMetrics, listenMetrics } from "./gateway-metrics.ts";

// A bad setting stops the gateway here with one line, before it listens anywhere.
let port: number;
let shutdownTimeout: number;
let assetArchive: ReturnType<typeof readAssetArchive>;
let appArchivePrefix: ReturnType<typeof readAppArchivePrefix>;
let releaseId: ReturnType<typeof readReleaseId>;
let pointerSettings: ReturnType<typeof readPointerSettings>;
let shellHeaders: ReturnType<typeof readShellHeaders>;
let preview: Awaited<ReturnType<typeof loadPreview>>;
try {
  port = readPort();
  shutdownTimeout = readShutdownTimeout();
  shellHeaders = readShellHeaders();
  appArchivePrefix = readAppArchivePrefix();
  assetArchive = readAssetArchive(appArchivePrefix);
  releaseId = readReleaseId();
  pointerSettings = readPointerSettings();
  preview = await loadPreview(readPreviewSettings());
} catch (error) {
  console.error(`od-platform gateway: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

const pointerReader = pointerSettings && createPointerReader(pointerSettings);
const motionPointer =
  registry.motionDelivery && pointerReader ? pointerReader(MOTION_PRODUCT) : undefined;
if (pointerSettings && !registry.motionDelivery && !registry.appDelivery?.length)
  throw new Error("DynamoDB pointers require registry delivery");
const appPointers = new Map(
  registry.appDelivery?.flatMap((app) =>
    pointerReader ? [[app, pointerReader(app)] as const] : [],
  ),
);
let testFeatureInputs: TestFeatureInputs | undefined;
try {
  const settings = readFeatureSettings();
  if (settings)
    testFeatureInputs = {
      read: featureSnapshotReader(settings),
      identity: motionFeatureIdentity(registry),
    };
} catch {
  console.warn("od-platform gateway: Test feature decisions disabled by invalid reader settings");
}

function createPointerReader(settings: NonNullable<ReturnType<typeof readPointerSettings>>) {
  const { table, region, roleArn, webIdentityTokenFile, profile } = settings;
  const requestHandler = {
    connectionTimeout: 1_000,
    requestTimeout: 2_000,
    throwOnRequestTimeout: true,
  };
  const client = new DynamoDBClient({
    region,
    maxAttempts: 1,
    requestHandler,
    credentials:
      profile !== undefined
        ? fromIni({ profile })
        : fromTokenFile({
            roleArn,
            webIdentityTokenFile,
            clientConfig: { region, maxAttempts: 1, requestHandler },
          }),
  });
  return (app: string) => dynamoCurrentReader(client, table, { environment: deployment, app });
}

const visitorConsent = readVisitorConsentSettings();
let draining = false;
const app = createGateway({
  registry,
  deployment,
  ...(visitorConsent && { visitorConsent }),
  ...(deployment === "test" && {
    testFeature: createTestFeatureDecision(registry, testFeatureInputs),
  }),
  campaignsPath,
  ...(shellDir ? { shellDir } : {}),
  ...(motionStore ? { motionStore } : {}),
  ...(motionPointer && { motionPointer }),
  ...(appStore && { appStore }),
  ...(appArchivePrefix && assetArchive && { appArchive: assetArchive }),
  appPointers,
  shellHeaders,
  ...(preview && { prFrontendPreview: preview }),
  ...(assetArchive && { assetArchive }),
  ...(releaseId && { releaseId }),
  isDraining: () => draining,
});
if (preview) startPreviewCleanup(preview);
let metricsPort: number | undefined;
try {
  metricsPort = readMetricsPort(port);
} catch {
  console.warn("od-platform gateway: metrics disabled by invalid port");
}
const metrics = metricsPort === undefined ? undefined : new GatewayMetrics();
const metricsServer =
  metrics && metricsPort !== undefined ? listenMetrics(metrics, metricsPort) : undefined;
const handleRequest = getRequestListener(app.fetch);
const requestsBySocket = new WeakMap<Socket, { pending: number }>();
const server = createServer((request, response) => {
  if (deployment === "test") observeRequest(request, response, releaseId, metrics);
  const { socket } = request;
  let requests = requestsBySocket.get(socket);
  if (!requests) {
    requests = { pending: 0 };
    requestsBySocket.set(socket, requests);
  }
  requests.pending += 1;
  response.once("finish", () => {
    requests.pending -= 1;
    if (draining && requests.pending === 0) socket.destroySoon();
  });
  return handleRequest(request, response);
});

process.on("SIGTERM", () => {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => {
    finishPendingRequests();
    server.closeAllConnections();
  }, shutdownTimeout);
  server.close((error) => {
    clearTimeout(deadline);
    finishPendingRequests();
    metricsServer?.closeAllConnections();
    metricsServer?.close();
    if (deployment === "test") process.stdout.write("", () => process.exit(error ? 1 : 0));
    else process.exit(error ? 1 : 0);
  });
});

server.listen(port, () => {
  console.log(`od-platform gateway listening on http://localhost:${port}`);
});
