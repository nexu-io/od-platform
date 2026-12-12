import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { RELEASE_HEADER } from "../../registry/release.ts";
import { checkReplicaAssets } from "./cluster.ts";

const bytes = Buffer.from("fixture");
const hash = createHash("sha256").update(bytes).digest("hex");
const response = {
  status: () => 200,
  headers: () => ({ [RELEASE_HEADER]: "current" }),
  body: async () => bytes,
};

test("bounds concurrent asset reads and verifies the last partial batch", async () => {
  const assets = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i), hash]));
  let active = 0;
  let peak = 0;
  const seen: string[] = [];
  await checkReplicaAssets(assets, "current", async (key) => {
    seen.push(key);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return response;
  });
  expect(peak).toBe(4);
  expect(seen).toEqual(Object.keys(assets));
});

test("reports a corrupt hash only after its in-flight peers finish", async () => {
  let finished = false;
  const check = checkReplicaAssets({ corrupt: "wrong", peer: hash }, "current", async (key) => {
    if (key === "peer") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      finished = true;
    }
    return response;
  });
  await expect(check).rejects.toThrow(/corrupt/u);
  expect(finished).toBe(true);
});
