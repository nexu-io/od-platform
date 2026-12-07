export function chunkReloadNotice(translate: (key: string) => string) {
  let notice: HTMLElement | undefined;
  return () => {
    if (notice) return;
    notice = document.createElement("aside");
    notice.className = "od-chunk-reload";
    notice.setAttribute("role", "alert");
    const reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = translate("Refresh");
    reload.addEventListener("click", () => window.location.reload());
    notice.append(translate("This page could not be opened"), reload);
    document.body.append(notice);
  };
}
