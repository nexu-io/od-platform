import { expect, it } from "vitest";
import { decide, rolloutVectors as vectors } from "@opendesignai/contracts/rollout";
const { flowId, rolloutId, revision, unit, now, endsAt } = vectors;
it.each(vectors.cases)(
  "groups $group at $percentage%",
  async ({ group, percentage, variant, reason, bucket }) => {
    const value = { rolloutId, stopped: false, include: [], exclude: [], percentage, endsAt };
    expect(
      await decide({ revision, state: "valid", value }, flowId, unit, { group, list: null }, now),
    ).toEqual({ variant, reason, revision });
    const bytes = new TextEncoder().encode(JSON.stringify([flowId, rolloutId, unit, group]));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    expect((new DataView(hash).getUint32(0) / 2 ** 32) * 100).toBeCloseTo(bucket, 6);
  },
);
