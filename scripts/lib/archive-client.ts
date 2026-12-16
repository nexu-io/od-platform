import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hasStagingPublisherSession as hasTemporaryPublisherSession } from "./env.ts";
import { tempDirectory } from "./temp-directory.ts";
import { join } from "node:path";
import { fileSha256 } from "./gateway-inventory.ts";
const execute = promisify(execFile);
export function archiveClient(
  scope: "Test" | "Production",
  account: string,
  region: string,
  bucket: string,
) {
  const aws = [
    "--region",
    region,
    "--no-cli-pager",
    "--cli-connect-timeout",
    "5",
    "--cli-read-timeout",
    "30",
  ];

  async function authorize(role: string) {
    if (!hasTemporaryPublisherSession()) throw new Error("Expected a temporary publisher session");
    const { stdout } = await execute("aws", [
      ...aws,
      "sts",
      "get-caller-identity",
      "--query",
      "Arn",
      "--output",
      "text",
    ]);
    if (!stdout.trim().startsWith(`arn:aws:sts::${account}:assumed-role/${role}/`))
      throw new Error(`Expected the dedicated ${scope} publisher for ${role}`);
  }

  async function object(key: string, path: string, sha: string, write = true) {
    const target = ["--expected-bucket-owner", account, "--bucket", bucket, "--key", key];
    if (write)
      try {
        await execute("aws", [
          ...aws,
          "s3api",
          "put-object",
          ...target,
          "--if-none-match",
          "*",
          "--checksum-sha256",
          Buffer.from(sha, "hex").toString("base64"),
          "--body",
          path,
        ]);
      } catch (error) {
        if (!(
          error instanceof Error &&
          "stderr" in error &&
          typeof error.stderr === "string" &&
          /\(PreconditionFailed\).*PutObject/.test(error.stderr)
        ))
          throw new Error(`${scope} App archive write failed`, { cause: error });
      }
    using scratch = tempDirectory("od-app-test-archive-");
    const copy = join(scratch.path, "object");
    await execute("aws", [...aws, "s3api", "get-object", ...target, copy]);
    if (fileSha256(copy) !== sha) throw new Error(`${scope} App archive digest mismatch: ${key}`);
  }

  return { authorize, object };
}
