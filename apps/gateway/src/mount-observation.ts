import type { SpecialRoute } from "./request-routes.ts";

const routes = new Map<string, SpecialRoute>([
  ["/auth/me", "mount.me"],
  ["/auth/logout", "mount.repair"],
  ["/auth/login", "mount.login"],
  ["/auth/callback", "mount.callback"],
  ["/auth/silent-complete", "mount.complete"],
  ["/motion-api/account/workspaces/switch", "mount.workspace"],
  ["/motion-api/account/summary", "mount.summary"],
  ["/motion-api/preview/open", "mount.open"],
]);

export function mountRoute(service: string | undefined, local: string | undefined) {
  if (local) return local === "/session" ? "mount.session" : "mount.logout";
  return routes.get(service ?? "");
}

type Stage =
  | "game_me"
  | "motion_me"
  | "game_logout"
  | "motion_logout"
  | "workspace_switch"
  | "motion_forward";
type Sample = { stage: Stage; duration_ms: number; status: number | null };

export function mountObservation(headers: Headers, requestId: string) {
  const ray = headers.get("cf-ray") ?? "";
  const incoming = headers.get("x-request-id") ?? "";
  const cfRay = /^[a-f0-9]{16}-[A-Z]{3}$/u.test(ray) ? ray : null;
  const ingress = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu.test(incoming)
    ? incoming
    : null;
  const stages: Sample[] = [];
  const started = performance.now();
  let gate: number | null = null;

  function correlate(target: Headers, auth: boolean) {
    target.set("x-od-request-id", requestId);
    if (cfRay) target.set("cf-ray", cfRay);
    else target.delete("cf-ray");
    if (auth) target.set("x-request-id", ingress ?? requestId);
  }

  async function measure(stage: Stage, execute: () => Promise<Response>) {
    const begin = performance.now();
    let status: number | null = null;
    try {
      const response = await execute();
      status = response.status;
      return response;
    } finally {
      stages.push({ stage, duration_ms: performance.now() - begin, status });
    }
  }

  function probe(
    request: Request,
    gameService: string,
    send: (request: Request) => Promise<Response>,
  ) {
    correlate(request.headers, true);
    const game = new URL(request.url).origin === gameService;
    const stage =
      request.method === "GET"
        ? game
          ? "game_me"
          : "motion_me"
        : game
          ? "game_logout"
          : request.url.endsWith("/auth/logout")
            ? "motion_logout"
            : "workspace_switch";
    return measure(stage, () => send(request));
  }
  return {
    probe,
    finishGate() {
      gate = performance.now() - started;
    },
    forward(request: Request, auth: boolean, execute: () => Promise<Response>) {
      correlate(request.headers, auth);
      return measure("motion_forward", execute);
    },
    fields: () => ({
      cf_ray: cfRay,
      ingress_request_id: ingress,
      mount_gate_ms: gate,
      mount_stages: stages.slice(),
    }),
  };
}
