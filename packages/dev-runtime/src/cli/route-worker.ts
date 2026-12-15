import type { ProductManifest } from "@opendesignai/contracts";
import { Worker } from "node:worker_threads";

export interface RouteReport {
  route: string;
  ok: boolean;
  error?: string;
  diagnostics: { severity: "info"; method: string; url: string }[];
  checks: { id: string; status: string; severity: string; message?: string }[];
}

export async function runRouteWorker(
  file: URL,
  manifest: ProductManifest,
  entry: string,
  route: string,
): Promise<RouteReport> {
  let worker: Worker | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<RouteReport>((complete, reject) => {
      worker = new Worker(file, { workerData: { manifest, entry, route } });
      deadline = setTimeout(() => reject(new Error("route TCK timed out")), 30_000);
      worker.once("message", (report: RouteReport) => complete(report));
      worker.once("error", reject);
      worker.once("exit", (code) =>
        reject(new Error(`route TCK exited before reporting: ${code}`)),
      );
    });
  } catch (error) {
    return {
      route,
      ok: false,
      checks: [],
      diagnostics: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(deadline);
    await worker?.terminate();
  }
}
