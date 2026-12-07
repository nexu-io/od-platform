import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

export function createLeavePrompt() {
  const listeners = new Set<() => void>();
  let current: { message: string; resolve(allowed: boolean): void } | null = null;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    ask(message: string) {
      current?.resolve(false);
      const { promise, resolve } = Promise.withResolvers<boolean>();
      current = { message, resolve };
      notify();
      return promise;
    },
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    answer(allowed: boolean) {
      const request = current;
      current = null;
      request?.resolve(allowed);
      notify();
    },
  };
}

export function LeaveDialog({ prompt }: { prompt: ReturnType<typeof createLeavePrompt> }) {
  const request = useSyncExternalStore(prompt.subscribe, prompt.getSnapshot, prompt.getSnapshot);
  const open = request !== null;
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  return (
    <dialog
      data-od-dialog=""
      ref={ref}
      className="od-leave-dialog"
      aria-labelledby="od-leave-title"
      aria-describedby="od-leave-message"
      onClose={(event) => {
        if (!event.currentTarget.open && prompt.getSnapshot()) prompt.answer(false);
      }}
      onCancel={(event) => {
        event.preventDefault();
        prompt.answer(false);
      }}
    >
      <h2 id="od-leave-title" className="od:text-lg od:font-semibold">
        Leave this page?
      </h2>
      <p id="od-leave-message" className="od:mt-2">
        {request?.message}
      </p>
      <div className="od:mt-6 od:flex od:justify-end od:gap-2">
        <button type="button" onClick={() => prompt.answer(false)}>
          Stay
        </button>
        <button type="button" onClick={() => prompt.answer(true)}>
          Leave
        </button>
      </div>
    </dialog>
  );
}
