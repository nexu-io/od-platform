export function silentSignIn(url: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.title = "OpenDesign session sync";
    frame.setAttribute("aria-hidden", "true");
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      frame.remove();
      resolve();
    };
    const timer = setTimeout(finish, 5000);
    signal.addEventListener("abort", finish, { once: true });
    frame.addEventListener("load", finish, { once: true });
    frame.src = url;
    document.body.appendChild(frame);
  });
}
