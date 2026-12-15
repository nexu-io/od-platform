export interface MotionRouteAsset {
  path: string;
  bytes: number;
  gzipBytes: number;
  depth: number;
  routeOnly: boolean;
}

export interface MotionRouteStartup {
  schema: 1;
  shellEntry: string;
  mount: string;
  mountPreload: string;
  explore: string;
  explorePreload: string;
  assets: MotionRouteAsset[];
  editor?: {
    mount: string;
    style: string;
    core?: { path: string; bytes: number };
  };
}

export const MOTION_ROUTE_BUDGET = {
  requests: 20,
  gzipBytes: 850_000,
  bytes: 3_500_000,
  depth: 6,
};

export function motionRouteHints(graph: MotionRouteStartup) {
  return graph.assets.filter(
    ({ path, routeOnly }) =>
      routeOnly || path === graph.mount || path === graph.explore || path === graph.explorePreload,
  );
}

export function motionRouteWithinBudget(graph: MotionRouteStartup) {
  return (
    graph.assets.length <= MOTION_ROUTE_BUDGET.requests &&
    graph.assets.every(({ depth }) => depth <= MOTION_ROUTE_BUDGET.depth) &&
    graph.assets.reduce((sum, asset) => sum + asset.bytes, 0) <= MOTION_ROUTE_BUDGET.bytes &&
    graph.assets.reduce((sum, asset) => sum + asset.gzipBytes, 0) <= MOTION_ROUTE_BUDGET.gzipBytes
  );
}
