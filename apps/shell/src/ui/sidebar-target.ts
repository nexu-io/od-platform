import { scenes, publicModel } from "../../../../registry/sidebar-media.ts";

export function sidebarTarget(
  key: string,
  path: string,
  layout: "desktop" | "drawer",
  current: URL,
) {
  const query = new URLSearchParams();
  if (layout === "desktop" && ["explore", "image", "video"].includes(key))
    query.set("entry", "workspace");
  if (key === "designStudio" || key === "motionStudio") {
    query.set("mode", key.slice(0, -6));
    if (key === "designStudio") query.set("scene", "prototype");
  }
  if (key === "image" || key === "video" || key === "audio") {
    const segment = current.pathname.split("/").at(-1);
    const scene = segment === "sound-effects" ? "sfx" : segment;
    if (
      scene &&
      scenes[key].includes(scene) &&
      /\/(?:create|audio|image|video|sound)\/[^/]+$/u.test(current.pathname)
    ) {
      path = path.replace(/\/(?:text-to-image|text-to-video|music)$/u, "/" + scene);
      const model = current.searchParams.get("model");
      if (
        model &&
        (path.startsWith("/") || publicModel(new URL(path).pathname, model)) &&
        /^[\w./:-]{1,128}$/u.test(model) &&
        current.searchParams.getAll("model").length === 1
      )
        query.set("model", model);
    }
  }
  return query.size ? path + "?" + query : path;
}

export function showUpgrade(plan?: string, interval?: string) {
  return (
    !/^(?:go[-_])?ultra(?:[-_\s]*(?:annual|yearly|year|monthly|month))?$/iu.test(plan ?? "") ||
    interval === "month" ||
    (!interval && /month(?:ly)?$/iu.test(plan ?? ""))
  );
}
