import { requestService, readResponse } from "../service.ts";
import { useEffect, useState } from "react";
import { studioTasks, studioOwnerHeader } from "../../../../registry/studio-sidebar.ts";
import { taskRows, type Task } from "./task-rows.ts";
type Result = { owner: string; rows?: Task[] | undefined; failed?: boolean };
export function useStudioTasks(owner: string | undefined, externalTasks: boolean, game: boolean) {
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let lastFocus = -Infinity;
    let busy = false;
    let polling = false;
    const refresh = async () => {
      if (busy) return;
      if (document.visibilityState !== "visible") {
        timer = undefined;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      const response = await requestService(studioTasks, {
        signal: controller.signal,
        headers: { [studioOwnerHeader]: owner },
      });
      const rows = response?.ok
        ? taskRows(await readResponse(response), externalTasks, game)
        : undefined;
      if (controller.signal.aborted) return;
      busy = false;
      if (!response || (!response.ok && response.status !== 502)) {
        polling = false;
        setResult({ owner, failed: true });
      } else if (rows) {
        polling = rows.some((row) => row.running);
        setResult({ owner, rows });
      } else {
        setResult((previous) => ({
          owner,
          failed: true,
          rows: previous?.owner === owner ? previous.rows : undefined,
        }));
      }
      timer = window.setTimeout(() => void refresh(), polling ? 2000 : 60000);
    };
    const focus = () => {
      if (document.visibilityState !== "visible" || busy) return;
      const remaining = 5000 - (performance.now() - lastFocus);
      if (remaining > 0) {
        if (timer === undefined) timer = window.setTimeout(() => void refresh(), remaining);
        return;
      }
      lastFocus = performance.now();
      void refresh();
    };
    void refresh();
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [owner, externalTasks, game, attempt]);
  const visible = owner && result?.owner === owner ? result : undefined;
  return {
    rows: visible?.rows,
    failed: visible?.failed,
    loaded: !!visible,
    retry: () => retry(attempt + 1),
  };
}
