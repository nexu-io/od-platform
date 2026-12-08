export interface MotionRouteAsset {
  path: string;
  bytes: number;
  gzipBytes: number;
  depth: number;
}

export interface MotionRouteStartup {
  schema: 1;
  shellEntry: string;
  mount: string;
  mountPreload: string;
  explore: string;
  assets: MotionRouteAsset[];
}

export const MOTION_ROUTE_BUDGET = {
  requests: 12,
  gzipBytes: 850_000,
  bytes: 3_500_000,
  depth: 6,
};

export function motionRouteHints(graph: MotionRouteStartup) {
  return graph.assets.filter(
    ({ path }) => path === graph.mount || path === graph.explore || path.endsWith(".css"),
  );
}
