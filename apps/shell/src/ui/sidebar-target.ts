const scenes = {
  image: ["text-to-image", "image-edit", "remove-background", "image-blend", "relight"],
  video: ["text-to-video", "image-to-video", "video-camera-control", "video-multi-shot"],
  audio: ["music", "speech", "sound-effects", "voice-clone"],
};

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
    const scene = current.pathname.split("/").at(-1);
    if (
      scene &&
      scenes[key].includes(scene) &&
      /\/(?:create|audio|image|video|sound)\/[^/]+$/u.test(current.pathname)
    ) {
      path = path.replace(/\/(?:text-to-image|text-to-video|music)$/u, "/" + scene);
      const model = current.searchParams.get("model");
      if (model && /^[\w./:-]{1,128}$/u.test(model)) query.set("model", model);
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
