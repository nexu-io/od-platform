import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { PR_PREVIEW_PATH } from "../../../../registry/pr-preview.ts";
import { isRecord } from "../../../../registry/motion-delivery.ts";

export async function previewCommand(args: string[], fetcher: typeof fetch = fetch) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      endpoint: { type: "string" },
      repo: { type: "string" },
      pr: { type: "string" },
      sha: { type: "string" },
      run: { type: "string" },
      artifact: { type: "string" },
      "token-file": { type: "string" },
      "access-client-id-file": { type: "string" },
      "access-client-secret-file": { type: "string" },
    },
  });
  const [action] = positionals;
  const pr = Number(values.pr);
  if (
    positionals.length !== 1 ||
    !action ||
    !["publish", "status", "revoke"].includes(action) ||
    !values.endpoint ||
    !values.repo ||
    !Number.isSafeInteger(pr) ||
    pr <= 0 ||
    !values.sha ||
    !/^[a-f0-9]{40}$/u.test(values.sha) ||
    !values["token-file"]
  )
    throw new Error(
      "Expected preview publish|status|revoke --endpoint HTTPS_ORIGIN --repo OWNER/REPO --pr NUMBER --sha SHA --token-file PATH (publish also requires --run and --artifact)",
    );
  const endpoint = new URL(values.endpoint);
  if (
    endpoint.protocol !== "https:" ||
    !/^od-pr-control\.(?:[a-z0-9-]+\.)*powerformer\.net$/u.test(endpoint.hostname) ||
    endpoint.origin !== values.endpoint ||
    endpoint.port
  )
    throw new Error("Expected an approved HTTPS preview control origin");
  const selection = { repo: values.repo, pr, sha: values.sha };
  let body: object = selection;
  if (action === "publish") {
    const run = Number(values.run);
    if (!values.artifact || !Number.isSafeInteger(run) || run <= 0)
      throw new Error("Publish requires --run NUMBER --artifact PATH");
    const artifact: unknown = JSON.parse(await readFile(values.artifact, "utf8"));
    if (
      !isRecord(artifact) ||
      !isRecord(artifact.receipt) ||
      typeof artifact.receipt.payload !== "string"
    )
      throw new Error("Invalid signed preview artifact");
    const receipt: unknown = JSON.parse(artifact.receipt.payload);
    if (!isRecord(receipt) || receipt.run !== run) throw new Error("Preview artifact run mismatch");
    body = { ...selection, receipt: artifact.receipt, files: artifact.files };
  } else if (values.run || values.artifact)
    throw new Error("--run and --artifact are publish-only");
  const token = (await readFile(values["token-file"], "utf8")).trim();
  if (token.length < 32) throw new Error("Invalid preview control credential");
  const clientIdFile = values["access-client-id-file"];
  const clientSecretFile = values["access-client-secret-file"];
  if (Boolean(clientIdFile) !== Boolean(clientSecretFile))
    throw new Error("Access service credentials require both file paths");
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });
  if (clientIdFile && clientSecretFile) {
    if (endpoint.hostname !== "od-pr-control.powerformer.net")
      throw new Error("Access service credentials require the fixed Test control origin");
    const id = (await readFile(clientIdFile, "utf8")).trim();
    const secret = (await readFile(clientSecretFile, "utf8")).trim();
    if (!id || !secret) throw new Error("Invalid Access service credentials");
    headers.set("CF-Access-Client-Id", id);
    headers.set("CF-Access-Client-Secret", secret);
  }
  const response = await fetcher(`${endpoint.origin}${PR_PREVIEW_PATH}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Preview ${action} failed (HTTP ${response.status})`);
  return (await response.json()) as unknown;
}
