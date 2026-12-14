import { expect, it } from "vitest";
import { archiveFiles } from "./archive-files.ts";

it("caps uploads at eight and drains a failed batch before returning", async () => {
  const files = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [i + ".js", "digest"]));
  let active = 0;
  let peak = 0;
  let completed = 0;
  await expect(
    archiveFiles("dir", "prefix/", files, async (key) => {
      active++;
      peak = Math.max(active, peak);
      await Promise.resolve();
      active--;
      completed++;
      if (key === "prefix/8.js") throw new Error("digest mismatch");
    }),
  ).rejects.toThrow("digest mismatch");
  expect(peak).toBe(8);
  expect(active).toBe(0);
  expect(completed).toBe(16);
});
