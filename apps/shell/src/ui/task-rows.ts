import { studioGame, studioRoot } from "../../../../registry/studio.ts";
import studioMenu from "../../../../registry/studio-sidebar.json" with { type: "json" };
export type Task = {
  to: string;
  title: string;
  updatedAt: number;
  pinned: boolean;
  running: boolean;
};

function task(entry: unknown, game: boolean, enabled: boolean): Task[] {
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
  const agent = studioRoot + "/agent";
  return [
    {
      to: game
        ? (enabled ? studioGame.home + "?game=" : agent + "?mode=" + studioGame.studio + "&game=") +
          id
        : agent + "/" + id,
      title: row.title || id,
      updatedAt: row.updatedAt,
      pinned: !game && row.pinned === true,
      running: !game && (row.state === "waiting" || row.state === "running"),
    },
  ];
}

export function taskRows(data: unknown, externalTasks: boolean, game: boolean) {
  if (
    !data ||
    typeof data !== "object" ||
    !("conversations" in data) ||
    !Array.isArray(data.conversations)
  )
    return;
  const external =
    externalTasks && "externalTasks" in data && Array.isArray(data.externalTasks)
      ? data.externalTasks
      : [];
  return [
    ...data.conversations.flatMap((entry: unknown) => task(entry, false, game)),
    ...external.flatMap((entry: unknown) => task(entry, true, game)),
  ].toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}
