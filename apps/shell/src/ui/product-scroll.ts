export function restoreProductScroll(
  main: HTMLElement,
  top: number,
  onDone: () => void,
): () => void {
  const input = new AbortController();
  const resize = new ResizeObserver(restore);
  const changes = new MutationObserver(observeContents);
  main.setAttribute("data-od-restored-scroll", "");

  function stop() {
    input.abort();
    resize.disconnect();
    changes.disconnect();
    main.removeAttribute("data-od-restored-scroll");
  }

  function restore() {
    if (input.signal.aborted || main.scrollHeight - main.clientHeight < top) return;
    resize.disconnect();
    changes.disconnect();
    main.scrollTo({ top, behavior: "instant" });
    onDone();
  }

  function finish() {
    stop();
    onDone();
  }

  function observeContents() {
    for (const child of main.children) resize.observe(child);
    restore();
  }

  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    main.addEventListener(event, finish, { passive: true, signal: input.signal });
  }
  resize.observe(main);
  changes.observe(main, { childList: true, subtree: true });
  observeContents();
  return stop;
}
