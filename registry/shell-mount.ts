export const motionMount = {
  mountBase: "/motion",
  servicePrefix: "/motion/_svc",
  shellAssetPrefix: "/motion/_shell",
} as const;

export type MotionMount = typeof motionMount & { exitOrigin: string; serviceBase: string };
