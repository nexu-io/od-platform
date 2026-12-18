import { requestService } from "../service.ts";
import { useEffect, useState } from "react";
import { studioGame, studioRoot } from "../../../../registry/studio.ts";
import studioMenu from "../../../../registry/studio-sidebar.json" with { type: "json" };
import { studioTasks } from "../../../../registry/studio-sidebar.ts";
import { ShellLink } from "./ShellLink.tsx";
import { useShellLanguage } from "./context.ts";

type Task = { to: string; title: string; updatedAt: number; pinned: boolean };

function task(entry: unknown, game: boolean): Task[] {
  if (!entry || typeof entry !== "object") return [];
  const row = entry as Record<string, unknown>;
  const id = game ? row.projectId : row.id;
  if (
    (game && row.studio !== studioGame.studio) ||
    typeof id !== "string" ||
    !/^[\w~-]+$/u.test(id) ||
    typeof row.title !== "string" ||
    (!game && row.title.startsWith(studioMenu.silentPublishTitle)) ||
    typeof row.updatedAt !== "number"
  )
    return [];
  return [
    {
      to: game ? studioGame.home + "?game=" + id : studioRoot + "/agent/" + id,
      title: row.title || id,
      updatedAt: row.updatedAt,
      pinned: !game && row.pinned === true,
    },
  ];
}

async function loadTasks(signal: AbortSignal) {
  const response = await requestService(studioTasks, { signal });
  if (!response?.ok) throw new Error("Task list unavailable");
  const data: unknown = await response.json();
  if (
    !data ||
    typeof data !== "object" ||
    !("conversations" in data) ||
    !Array.isArray(data.conversations)
  )
    throw new Error("Invalid task list");
  const external =
    "externalTasks" in data && Array.isArray(data.externalTasks) ? data.externalTasks : [];
  return [
    ...data.conversations.flatMap((entry: unknown) => task(entry, false)),
    ...external.flatMap((entry: unknown) => task(entry, true)),
  ].toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}

export function StudioTasks({ close, empty }: { close: () => void; empty: string }) {
  const { t } = useShellLanguage();
  const [rows, setRows] = useState<Task[] | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void loadTasks(controller.signal).then(
        (tasks) => {
          if (!controller.signal.aborted) setRows(tasks);
        },
        () => {
          if (!controller.signal.aborted) setRows(null);
        },
      );
    };
    refresh();
    const interval = window.setInterval(refresh, 60000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [attempt]);
  if (rows === undefined) return <p role="status">{t("Loading…")}</p>;
  if (!rows)
    return (
      <button
        type="button"
        className="od-side-row"
        onClick={() => {
          setRows(undefined);
          retry(attempt + 1);
        }}
      >
        {t("Retry")}
      </button>
    );
  if (!rows.length) return <p>{empty}</p>;
  return rows.map((row) => (
    <ShellLink to={row.to} key={row.to} className="od-side-row" onNavigate={close}>
      {row.pinned && <span aria-hidden="true">★</span>}
      <span className="od-side-label">{row.title}</span>
    </ShellLink>
  ));
}
