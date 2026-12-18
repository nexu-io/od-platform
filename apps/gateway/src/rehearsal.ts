import { overlay } from "../../../registry/game-test-overlay.ts";
import { TEST_MOTION_PARTITION } from "../../../registry/motion-delivery.ts";
import { studioLegacyTestOrigin } from "../../../registry/studio.ts";
import registrations from "../../../registry/rehearsal-targets.json" with { type: "json" };

export const targets = {
  cover: { ...overlay, motionPartition: TEST_MOTION_PARTITION },
  sm: { ...overlay, ...registrations.sm, origin: studioLegacyTestOrigin },
};
export type TestTarget = keyof typeof targets;
export function motionPartition(value: unknown) {
  return Object.values(targets).some((target) => target.motionPartition === value);
}
export function testServices(name: TestTarget = "cover") {
  return targets[name];
}
