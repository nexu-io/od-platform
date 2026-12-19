import { request as https } from "node:https";
import type { IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../registry/motion-delivery.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";
import { readFileSync } from "node:fs";

const gateway = "app_3c25fc36b31149c5a31a993e0ab9ba64";
const cover = "app_134d01e0a32c4d94b14ee2371d3410e1";
const apps = [gateway, cover];
const repo = "nexu-io/od-platform";

function checkTargets(value: unknown, app: string) {
  const expected = new Set(app === gateway ? ["test", "prod"] : ["test"]);
  if (
    !isRecord(value) ||
    !isRecord(value.app) ||
    value.app.id !== app ||
    value.app.archived_at !== null ||
    !Array.isArray(value.targets)
  )
    throw new Error("Missing or inactive Orbit application");
  for (const target of value.targets) {
    if (
      !isRecord(target) ||
      target.app_id !== app ||
      typeof target.environment_id !== "string" ||
      !expected.delete(target.environment_id) ||
      typeof target.config_json !== "string" ||
      JSON.parse(target.config_json)?.autoDeploy !== "off"
    )
      throw new Error("Unexpected target or autoDeploy is not explicitly off");
  }
  if (expected.size) throw new Error("Missing Orbit target");
}

async function orbitRequest(url: string, init: { headers: Record<string, string>; body?: string }) {
  const method = init.body ? "POST" : "GET";
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    https(url, { method, headers: init.headers, signal: AbortSignal.timeout(30_000) }, resolve)
      .on("error", reject)
      .end(init.body);
  });
  if (response.statusCode !== (init.body ? 201 : 200)) {
    response.resume();
    throw new Error(`Orbit request failed with HTTP ${response.statusCode}`);
  }
  const data = await json(response);
  if (!isRecord(data)) throw new Error("Invalid Orbit response");
  return data;
}

function stopRegistration(message: string): never {
  console.error("::error::" + message);
  throw new Error(message);
}

export async function registerProductionHost(
  args: string[],
  access: { reader: string; sponsor: string; build: string },
  request = orbitRequest,
) {
  const [sourceSha, run, attempt, appId, digest, archived, smoked] = args;
  if (
    !sourceSha ||
    !/^[a-f0-9]{40}$/.test(sourceSha) ||
    !run ||
    !/^[1-9]\d{0,14}$/.test(run) ||
    !attempt ||
    !/^[1-9]\d{0,8}$/.test(attempt) ||
    !appId ||
    !apps.includes(appId) ||
    !digest ||
    !RELEASE_DIGEST.test(digest) ||
    archived !== digest ||
    smoked !== digest
  )
    throw new Error("Invalid production host identity, smoke or archive");

  const buildId = `${repo}:${run}.${attempt}`;
  const buildUrl = `https://github.com/${repo}/actions/runs/${run}`;
  const sourceRef = "refs/heads/main";
  const artifact = { kind: "container", digest, uri: `ghcr.io/${repo}-gateway@${digest}` };
  const read = (path: string) =>
    request("https://orbit.powerformer.net/api/v1/" + path, {
      headers: {
        "X-Jarvis-Agent-Token": access.reader,
        "X-Jarvis-Sponsor": access.sponsor,
        "Cache-Control": "no-cache",
      },
    });

  function receipt(row: Record<string, unknown>, app: string) {
    if (
      row.app_id !== app ||
      row.build_id !== buildId ||
      row.digest !== digest ||
      row.source_ref !== sourceRef ||
      row.source_sha !== sourceSha ||
      row.build_url !== buildUrl ||
      row.available !== 1 ||
      row.pr_number !== null ||
      row.build_request_id != null ||
      typeof row.artifact_json !== "string" ||
      !isDeepStrictEqual(JSON.parse(row.artifact_json), artifact) ||
      typeof row.id !== "string" ||
      !/^rel_[A-Za-z0-9_-]+$/.test(row.id)
    )
      throw new Error("Conflicting Orbit release");
    return row.id;
  }

  async function* history(app: string, kind: "releases" | "deployments") {
    const path = kind === "releases" ? `apps/${app}/releases?` : `deployments?appId=${app}&`;
    const seen = new Set<string>();
    for (let offset = 0; ; offset += 100) {
      const { items } = await read(`${path}limit=100&offset=${offset}`);
      if (!Array.isArray(items) || items.length > 100) throw new Error(`Invalid ${kind} page`);
      for (const row of items) {
        if (
          !isRecord(row) ||
          row.app_id !== app ||
          typeof row.id !== "string" ||
          !row.id ||
          seen.has(row.id)
        )
          throw new Error(`Invalid or unstable ${kind} history`);
        seen.add(row.id);
        yield row;
      }
      if (items.length < 100) return;
    }
  }

  async function existing(app: string) {
    let match: string | undefined;
    for await (const row of history(app, "releases")) {
      if (typeof row.build_id !== "string" || typeof row.digest !== "string")
        throw new Error("Invalid release history");
      if (row.build_id !== buildId && row.digest !== digest) continue;
      if (match) throw new Error("Duplicate Orbit release");
      match = receipt(row, app);
    }
    return match;
  }

  async function verifyTargets(app: string) {
    checkTargets(await read(`apps/${app}`), app);
  }

  async function checkDeployments(app: string, release: unknown) {
    for await (const row of history(app, "deployments")) {
      if (typeof row.release_id !== "string" || !row.release_id)
        throw new Error("Missing deployment release ID");
      if (row.release_id === release) return `Unexpected deployment for ${app}`;
    }
  }

  const matches = await Promise.all(apps.map(existing));
  await Promise.all(apps.map(verifyTargets));
  const found = matches[apps.indexOf(appId)];
  if (found) return found;
  let result;
  try {
    result = await request("https://orbit.powerformer.com/api/automation/v1/releases", {
      headers: {
        Authorization: "Bearer " + access.build,
        "Idempotency-Key": buildId + ":" + appId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ appId, sourceRef, sourceSha, buildId, buildUrl, artifact }),
    });
  } catch {
    stopRegistration(
      `STOP. Registration outcome unknown for ${appId}, build ${buildId}, digest ${digest}. Keep the configuration freeze in place. Post-registration checks did not run. Use read-only Orbit access to check releases and deployments for both the gateway and Cover before deciding whether to retry.`,
    );
  }
  const checks = await Promise.all(
    apps.flatMap((app) => [
      verifyTargets(app).catch(() => `Cannot confirm autoDeploy off for all targets of ${app}`),
      checkDeployments(app, result.id).catch(() => `Cannot verify deployments for ${app}`),
    ]),
  );
  let release: string | undefined;
  try {
    release = receipt(result, appId);
  } catch {
    checks.push("Conflicting Orbit release receipt");
  }
  const failures = checks.filter(Boolean).join(". ");
  if (!release || failures) {
    stopRegistration(
      `STOP after registration POST for ${appId} (${release ?? buildId}). ${failures}. Inspect Orbit before retrying.`,
    );
  }
  return release;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [reader, sponsor, build] = readFileSync(0, "utf8").split("\0");
  if (!reader || !sponsor || !build || reader === build)
    throw new Error("Expected a sponsored Orbit reader and a separate destination build token");
  const id = await registerProductionHost(args, { reader, sponsor, build });
  console.log(
    `Orbit release ${id} for ${args[3]} at ${args[4]} from ${repo}:${args[1]}.${args[2]}`,
  );
}
