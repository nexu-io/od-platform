import { expect, it } from "vitest";
import { taskRows } from "./task-rows.ts";
import { studioSidebar } from "../../../../registry/studio-sidebar.ts";

it("keeps site destinations and history independent from Game and cloud external task visibility", () => {
  const data = {
    conversations: [{ id: "chat", title: "draft", updatedAt: 1, state: "running" }],
    externalTasks: [{ studio: "game", projectId: "demo", title: "external", updatedAt: 2 }],
  };
  const menu = studioSidebar({ game: false, forward: true });
  expect(menu.tasks).toBe(true);
  expect(menu.externalTasks).toBe(false);
  expect(menu.items.gameStudio).toBeUndefined();
  expect(taskRows(data, false, true)).toMatchObject([{ title: "draft", running: true }]);
  expect(taskRows(data, true, true)?.[0]?.to).toBe("/studio/game/?game=demo");
  expect(taskRows(data, true, false)?.[0]?.to).toBe("/studio/agent?mode=game&game=demo");
  expect(studioSidebar({ game: false, forward: false }).items).toEqual({
    motionStudio: "/studio/motion",
  });
});
