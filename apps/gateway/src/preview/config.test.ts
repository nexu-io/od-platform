import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPreviewSettings } from "../env.ts";
import { loadPreview } from "./config.ts";

const configPath = "preview-config.json";
const deploymentConfig = {
  OD_DEPLOYMENT_ENV: "test",
  OD_PR_PREVIEW_CONFIG: configPath,
  OD_PR_PREVIEW_ROLE_ARN: "preview-role",
  AWS_ROLE_ARN: "archive-role",
  OD_POINTER_DDB_READ_ROLE_ARN: "pointer-role",
  OD_ASSET_ARCHIVE_BUCKET: "archive-bucket",
  AWS_WEB_IDENTITY_TOKEN_FILE: "projected-token",
};

function stubEnvironment(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}
afterEach(() => vi.unstubAllEnvs());

describe("preview deployment settings", () => {
  it.each(["prod", "production", "staging", "", "TEST"])(
    "ignores even invalid preview settings in %j",
    (environment) => {
      stubEnvironment({
        ...deploymentConfig,
        OD_DEPLOYMENT_ENV: environment,
        OD_PR_PREVIEW_ROLE_ARN: "archive-role",
      });
      expect(readPreviewSettings()).toBeUndefined();
    },
  );
  it.each(["test", "gr-a"])(
    "requires opt-in and uses a distinct preview reader/writer role in %s",
    (environment) => {
      stubEnvironment({
        ...deploymentConfig,
        OD_DEPLOYMENT_ENV: environment,
        OD_PR_PREVIEW_CONFIG: undefined,
      });
      expect(readPreviewSettings()).toBeUndefined();
      vi.stubEnv("OD_PR_PREVIEW_CONFIG", configPath);
      expect(readPreviewSettings()).toEqual({
        deployment: environment,
        path: configPath,
        roleArn: "preview-role",
        archiveBucket: "archive-bucket",
        webIdentityTokenFile: "projected-token",
      });
      vi.stubEnv("OD_PR_PREVIEW_ROLE_ARN", undefined);
      expect(readPreviewSettings()?.roleArn).toBeUndefined();
      for (const role of ["archive-role", "pointer-role"]) {
        vi.stubEnv("OD_PR_PREVIEW_ROLE_ARN", role);
        expect(() => readPreviewSettings()).toThrow("Preview role must differ");
      }
    },
  );
});

describe("preview config loader", () => {
  let root: string;
  let file: string;
  let config: object;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "preview-config-"));
    file = join(root, "config.json");
    const publicKeyPath = join(root, "publisher.pem");
    const controlTokenPath = join(root, "control");
    const githubTokenPath = join(root, "github");
    await writeFile(
      publicKeyPath,
      generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }),
    );
    await writeFile(controlTokenPath, randomBytes(32).toString("hex"));
    await writeFile(githubTokenPath, randomBytes(32).toString("hex"));
    config = {
      domain: "powerformer.net",
      accessIssuer: "https://fixture.cloudflareaccess.com",
      publicKeyPath,
      controlTokenPath,
      githubTokenPath,
      reservedAudiences: ["a".repeat(64)],
      sources: [{ repo: "owner/product", app: "alpha", workflowId: 123, hostLabel: "alpha" }],
    };
    stubEnvironment({ ...deploymentConfig, OD_PR_PREVIEW_CONFIG: file });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("loads a local private store without AWS credentials and leaves unset config off", async () => {
    vi.stubEnv("OD_PR_PREVIEW_ROLE_ARN", undefined);
    await writeFile(
      file,
      JSON.stringify({ ...config, store: { type: "file", directory: join(root, "data") } }),
    );
    const service = await loadPreview(readPreviewSettings());
    expect(typeof service).toBe("function");
    expect(await loadPreview(undefined)).toBeUndefined();
  });

  it("rejects the stable archive, missing dedicated identity and blank storage fields before AWS access", async () => {
    for (const store of [
      { type: "s3", bucket: "archive-bucket", region: "us-east-1" },
      { type: "s3", bucket: " ", region: "us-east-1" },
      { type: "s3", bucket: "preview-bucket", region: " " },
    ]) {
      await writeFile(file, JSON.stringify({ ...config, store }));
      await expect(loadPreview(readPreviewSettings())).rejects.toThrow(/Preview (bucket|S3)/u);
    }
    await writeFile(
      file,
      JSON.stringify({
        ...config,
        store: { type: "s3", bucket: "preview-bucket", region: "us-east-1" },
      }),
    );
    expect(typeof (await loadPreview(readPreviewSettings()))).toBe("function");
    vi.stubEnv("OD_PR_PREVIEW_ROLE_ARN", undefined);
    await expect(loadPreview(readPreviewSettings())).rejects.toThrow("dedicated bucket and IRSA");
  });
});
