export const scenes = {
  image: ["text-to-image", "image-edit", "remove-background", "image-blend", "relight"],
  video: ["text-to-video", "image-to-video", "video-camera-control", "video-multi-shot"],
  audio: ["music", "speech", "sfx", "voice-clone", "voice-changer", "dubbing", "stems"],
};

export function publicModel(path: string, model: string) {
  return (
    (path === "/create/text-to-image" || path === "/create/image-edit") &&
    model === "nano-banana-3-lite"
  );
}
