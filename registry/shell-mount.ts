export const motionMount = {
  mountBase: "/motion",
  servicePrefix: "/motion/_svc",
  shellAssetPrefix: "/motion/_shell",
} as const;

export const motionExitAliases =
  /^\/motion\/(explore|community|settings|studios\/game|game|design|agent|super-agent|pricing|billing)(?=\/|$)/u;

export type MotionMount = typeof motionMount & { exitOrigin: string; serviceBase: string };
