import { join } from "node:path";

export async function archiveFiles(
  dir: string,
  prefix: string,
  inventory: Record<string, string>,
  upload: (key: string, path: string, sha: string) => Promise<void>,
) {
  const files = Object.entries(inventory);
  for (let start = 0; start < files.length; start += 8) {
    const results = await Promise.allSettled(
      files
        .slice(start, start + 8)
        .map(([file, hash]) => upload(prefix + file, join(dir, file), hash)),
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
}
