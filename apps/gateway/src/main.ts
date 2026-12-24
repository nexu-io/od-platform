import { production } from "../../../registry/production-release.ts";
import { productionKey } from "./production-release.ts";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { gatewayListener } from "./gateway-listener.ts";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { gamePointerApp, motionTestKey, mountedReader } from "./game-mount.ts";
import { dynamoCurrentReader } from "./pointers/dynamo.ts";
import { readAssetArchive } from "./asset-archive.ts";
import { productionRequestListener } from "./production-site.ts";
import { attachSiteErrors, SiteResponse } from "./site-response.ts";
import { gameFullSite, productionListener } from "./game-full-site.ts";
import type { GatewayOptions } from "./app.ts";
import { createTestFeatureDecision, type TestFeatureInputs } from "./feature-decision.ts";
import { featureSnapshotReader, motionFeatureIdentity } from "./feature-runtime.ts";
import {
  appStore,
  campaignsPath,
  deployment,
  motionStore,
  readGameCloudflare,
  readGameSigning,
  readGameFullSite,
  hasConfiguredServiceUpstreams,
  readProductionSite,
  readMotionMount,
  readMotionEditorPreload,
  readPort,
  readMetricsPort,
  opsPodIp,
  observationEnv,
  readFeatureSettings,
  readStatisticsConsentSettings,
  readVisitorConsentSettings,
  readTrafficDrillSettings,
  testTrafficDrillRequested,
  readPointerSettings,
  readAppArchivePrefix,
  readPreviewSettings,
  readDesignTestSettings,
  readDesignMachineSetting,
  readReleaseId,
  readResponseHeaderHosts,
  readShellHeaders,
  readShutdownSettings,
  readHttpTimeouts,
  registryPath,
  shellDir,
} from "./env.ts";
import { loadPreview, startPreviewCleanup } from "./preview/config.ts";
import { designMachineVerifier } from "./design-test-machine.ts";
import { accessVerifier } from "./preview/access.ts";
import { parseRegistry } from "./registry.ts";
import { finishPendingRequests, observeRequest } from "./request-observation.ts";
import { GatewayMetrics, listenMetrics } from "./gateway-metrics.ts";
import { createTrafficDrillStore } from "./traffic-drill.ts";
import { createSyntheticVisitorKeys } from "./visitor-grants.ts";
import { createSyntheticSessionController } from "./session-observation.ts";
import { loadStatisticsConsent } from "./statistics-consent-runtime.ts";

// A bad setting stops the gateway here with one line, before it listens anywhere.
let mount: ReturnType<typeof readMotionMount>;
let productionSite: ReturnType<typeof readProductionSite>;
let fullSite: ReturnType<typeof readGameFullSite>;
let motionEditorPreload: ReturnType<typeof readMotionEditorPreload>;
let port: number;
let httpTimeouts: ReturnType<typeof readHttpTimeouts>;
let shutdown: ReturnType<typeof readShutdownSettings>;
let assetArchive: ReturnType<typeof readAssetArchive>;
let appArchivePrefix: ReturnType<typeof readAppArchivePrefix>;
let releaseId: ReturnType<typeof readReleaseId>;
let pointerSettings: ReturnType<typeof readPointerSettings>;
let responseHeaderHosts: ReadonlySet<string>;
let shellHeaders: ReturnType<typeof readShellHeaders>;
let preview: Awaited<ReturnType<typeof loadPreview>>;
let designSettings: ReturnType<typeof readDesignTestSettings>;
let designMachinePath: ReturnType<typeof readDesignMachineSetting>;
try {
  productionSite = readProductionSite();
  mount = readMotionMount();
  fullSite = readGameFullSite(mount);
  motionEditorPreload = readMotionEditorPreload();
  port = readPort();
  httpTimeouts = readHttpTimeouts();
  shutdown = readShutdownSettings(Boolean(productionSite?.forward));
  responseHeaderHosts = readResponseHeaderHosts();
  shellHeaders = readShellHeaders();
  appArchivePrefix = readAppArchivePrefix();
  assetArchive = readAssetArchive(appArchivePrefix);
  releaseId = readReleaseId();
  pointerSettings = readPointerSettings();
  preview = await loadPreview(readPreviewSettings());
  designSettings = readDesignTestSettings();
  designMachinePath = readDesignMachineSetting(deployment, Boolean(designSettings));
} catch (error) {
  console.error(`od-platform gateway: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (!productionSite?.forward && hasConfiguredServiceUpstreams())
  console.warn("od-platform gateway: Design/OpenTV API upstreams require OD_PROD_FULL_SITE=1");

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

const pointerReader = pointerSettings && createPointerReader(pointerSettings);
const motionPointer =
  registry.motionDelivery && pointerReader ? pointerReader(MOTION_PRODUCT) : undefined;
if (!productionSite && pointerSettings && !registry.motionDelivery && !registry.appDelivery?.length)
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
  return (app: string) => {
    const key =
      app === MOTION_PRODUCT && registry.motionTestPartition
        ? motionTestKey(registry.motionTestPartition, deployment, table, region)
        : gamePointerApp(app, registry.gameTestPartition, deployment, table, region);
    return mountedReader(
      app,
      key,
      dynamoCurrentReader(client, table, { environment: deployment, app: key }),
    );
  };
}

let metricsPort: number | undefined;
try {
  metricsPort = readMetricsPort(port);
} catch {
  console.warn("od-platform gateway: metrics disabled by invalid port");
}
const metrics = metricsPort === undefined ? undefined : new GatewayMetrics();
const configuredVisitorConsent = readVisitorConsentSettings();
function loadTrafficDrill() {
  const settings = readTrafficDrillSettings();
  if (!settings || metricsPort !== 8080 || !configuredVisitorConsent) return;
  if ([settings.writer, settings.grant, settings.authority].includes(configuredVisitorConsent.gate))
    return;
  const keys = createSyntheticVisitorKeys(deployment, configuredVisitorConsent);
  if (!keys) return;
  const store = createTrafficDrillStore(settings);
  let controller: ReturnType<typeof createSyntheticSessionController>;
  try {
    controller = createSyntheticSessionController({
      deployment,
      origin: configuredVisitorConsent.origin,
      enabled: true,
      readGrant: store.grants.read,
      revoke: store.revoke,
    });
  } catch {
    controller = undefined;
  }
  if (!controller) {
    void store.close();
    return;
  }
  return {
    store,
    controller,
    visitorConsent: { ...configuredVisitorConsent, shared: { store: store.grants, ...keys } },
  };
}
let drill: ReturnType<typeof loadTrafficDrill>;
try {
  drill = loadTrafficDrill();
} catch {
  drill = undefined;
}
if (testTrafficDrillRequested && !drill)
  console.warn("od-platform gateway: restricted synthetic drill unavailable");
const visitorConsent = testTrafficDrillRequested ? drill?.visitorConsent : configuredVisitorConsent;
const verifyDesign = designSettings && accessVerifier(designSettings.issuer, fetch, Date.now);
const designAudience = designSettings?.audience;
let statisticsConsent: Awaited<ReturnType<typeof loadStatisticsConsent>> | undefined;
try {
  const settings = readStatisticsConsentSettings();
  if (settings) statisticsConsent = await loadStatisticsConsent(registry, settings);
} catch {
  console.warn("od-platform gateway: Test statistics consent disabled");
}
let shuttingDown = false;
let draining = false;
const options: GatewayOptions = {
  ...(mount && { mount }),
  ...((mount || productionSite?.motion) && { motionEditorPreload }),
  gameCloudflare: readGameCloudflare(),
  gameSigning: readGameSigning(),
  registry,
  ...(mount?.ogsdGame && fullSite && { ogsdTrusted: fullSite.trusted }),
  deployment,
  ...(verifyDesign &&
    designAudience && { designTest: (request: Request) => verifyDesign(request, designAudience) }),
  ...(designSettings &&
    designMachinePath && {
      designMachine: designMachineVerifier(
        designSettings.issuer,
        designSettings.audience,
        designMachinePath,
      ),
    }),
  ...(visitorConsent && { visitorConsent }),
  ...(statisticsConsent && { statisticsConsent }),
  ...(drill && { trafficDrillController: drill.controller }),
  ...(deployment === "test" && {
    testFeature: createTestFeatureDecision(registry, testFeatureInputs),
    ...(metrics && { featureTiming: metrics.featureTiming.bind(metrics) }),
  }),
  campaignsPath,
  ...(shellDir ? { shellDir } : {}),
  ...(motionStore ? { motionStore } : {}),
  ...(motionPointer && { motionPointer }),
  ...(appStore && { appStore }),
  ...(appArchivePrefix && assetArchive && { appArchive: assetArchive }),
  ...(appArchivePrefix === production.prefix && { productionKeys: productionKey }),
  appPointers,
  responseHeaderHosts,
  shellHeaders,
  ...(preview && { prFrontendPreview: preview }),
  ...(assetArchive && { assetArchive }),
  ...(releaseId && { releaseId }),
  isShuttingDown: () => shuttingDown,
  isDraining: () => draining,
};

const handleRequest = productionSite
  ? productionRequestListener(options, productionSite)
  : gatewayListener(options);
if (preview) startPreviewCleanup(preview);
const metricsServer =
  metrics && metricsPort !== undefined && observationEnv
    ? listenMetrics(metrics, metricsPort, observationEnv, opsPodIp)
    : undefined;
const requestsBySocket = new WeakMap<Socket, { pending: number }>();
const site = productionSite
  ? productionListener(productionSite, () => draining, metrics)
  : fullSite && gameFullSite(fullSite, () => draining, metrics);
const serverOptions = site ? { ...httpTimeouts, ServerResponse: SiteResponse } : httpTimeouts;
const server = createServer(serverOptions, (request, response) => {
  if (observationEnv)
    observeRequest(
      request,
      response,
      observationEnv === "test" ? { env: "test", drill: drill?.store } : { env: "prod" },
      releaseId,
      metrics,
    );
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
  if (site?.handle(request, response)) return;
  return handleRequest(request, response);
});

if (site) {
  server.on("upgrade", site.upgrade);
  attachSiteErrors(server);
}

process.on("SIGTERM", () => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (shutdown.delay > 0) setTimeout(beginDrain, shutdown.delay);
  else beginDrain();
});

function beginDrain() {
  draining = true;
  const deadline = setTimeout(() => {
    finishPendingRequests("drain_timeout");
    drill?.controller.close();
    void drill?.store.close();
    site?.close();
    server.closeAllConnections();
  }, shutdown.timeout);
  server.close((error) => {
    clearTimeout(deadline);
    finishPendingRequests();
    drill?.controller.close();
    metricsServer?.closeAllConnections();
    metricsServer?.close();
    const exit = () => {
      if (observationEnv) process.stdout.write("", () => process.exit(error ? 1 : 0));
      else process.exit(error ? 1 : 0);
    };
    if (drill)
      void Promise.race([
        drill.store.close(),
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]).then(exit);
    else exit();
  });
}

server.listen(port, () => {
  console.log(`od-platform gateway listening on http://localhost:${port}`);
});
