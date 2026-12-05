/**
 * `projects@1`: the project the user is working on, so the shell frame (breadcrumb, recent
 * projects, later Super Agent context) can show it without importing product code. Project
 * data itself stays in the product's service.
 */
import type { CapabilityDefinition } from "./types.ts";

export type ProjectRef = {
  id: string;
  title?: string;
  /**
   * In-app path that reopens the project, e.g. `/motion/editor/p_123`. It must pass
   * `isInAppPath()`: `setActive` refuses any other value (`javascript:…`, `//host`, `https:`
   * URLs) with `INVALID_PARAMS`.
   */
  href?: string;
};

export type ProjectsV1 = {
  methods: {
    getActive: { params: Record<string, never>; result: { project: ProjectRef | null } };
    /**
     * Tells the shell which project is open; `null` when the product closes it. Fails with
     * `INVALID_PARAMS` when `project.href` is not an in-app path.
     */
    setActive: { params: { project: ProjectRef | null }; result: null };
  };
  events: {
    activeChanged: { project: ProjectRef | null };
  };
};

export const PROJECTS_V1: CapabilityDefinition = {
  id: "projects@1",
  methods: ["getActive", "setActive"],
  events: ["activeChanged"],
};
