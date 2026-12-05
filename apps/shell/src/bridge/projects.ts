import {
  hostErr,
  hostOk,
  isInAppPath,
  provideCapability,
  type ProjectRef,
} from "@opendesignai/contracts";

export function createProjects() {
  let active: ProjectRef | null = null;
  let owner: string | null = null;
  const listeners = new Set<() => void>();
  return {
    getActive: () => active,
    setActive(product: string, project: ProjectRef | null) {
      owner = project === null ? null : product;
      active = project;
      for (const listen of Array.from(listeners)) listen();
    },
    clear(product: string) {
      if (owner === product) this.setActive(product, null);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function projectsProvider(
  projects: ReturnType<typeof createProjects>,
  isMounted: () => boolean,
) {
  return provideCapability("projects@1", {
    getActive: () => hostOk({ project: projects.getActive() }),
    setActive: ({ project }, host) => {
      if (project !== null && typeof project?.id !== "string") {
        return hostErr("INVALID_PARAMS", "project must be null or have an id");
      }
      if (project !== null && project.href !== undefined && !isInAppPath(project.href)) {
        return hostErr("INVALID_PARAMS", "project.href must be an in-app path");
      }
      if (project !== null && project.title !== undefined && typeof project.title !== "string") {
        return hostErr("INVALID_PARAMS", "project.title must be a string");
      }
      if (!isMounted()) return hostErr("UNSUPPORTED", "the product is unmounting");
      projects.setActive(host.product, project);
      host.emit("projects@1", "activeChanged", { project });
      return hostOk(null);
    },
  });
}
