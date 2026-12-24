import type { Decision, Rule, Unit } from "./index.ts";

export const rolloutVectors: {
  flowId: string;
  rolloutId: string;
  unit: Unit;
  revision: string;
  now: number;
  endsAt: number;
  cases: readonly {
    group: string;
    percentage: Rule["percentage"];
    bucket: number;
    variant: Decision["variant"];
    reason: Decision["reason"];
  }[];
} = {
  flowId: "landing-prompt-to-studio",
  rolloutId: "batch-a",
  unit: "operation",
  revision: "12",
  now: 0,
  endsAt: 1000,
  cases: [
    {
      group: "00000000-0000-4000-8000-000000000003",
      percentage: 20,
      bucket: 11.295693,
      variant: "new",
      reason: "bucket",
    },
    {
      group: "00000000-0000-4000-8000-000000000012",
      percentage: 20,
      bucket: 22.105166,
      variant: "old",
      reason: "not_in_bucket",
    },
    {
      group: "00000000-0000-4000-8000-000000000012",
      percentage: 50,
      bucket: 22.105166,
      variant: "new",
      reason: "bucket",
    },
    {
      group: "00000000-0000-4000-8000-000000000001",
      percentage: 50,
      bucket: 62.333762,
      variant: "old",
      reason: "not_in_bucket",
    },
    {
      group: "00000000-0000-4000-8000-000000000010",
      percentage: 0,
      bucket: 7.437679,
      variant: "old",
      reason: "not_in_bucket",
    },
    {
      group: "00000000-0000-4000-8000-000000000019",
      percentage: 50,
      bucket: 40.845437,
      variant: "new",
      reason: "bucket",
    },
  ],
};
