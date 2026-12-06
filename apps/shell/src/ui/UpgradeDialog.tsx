import { useEffect, useRef, useSyncExternalStore } from "react";
import { useShell } from "./context.ts";

export function UpgradeDialog() {
  const { billing } = useShell();
  const upgrade = useSyncExternalStore(billing.subscribe, billing.snapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = upgrade !== null;
  useEffect(() => {
    const current = dialog.current;
    if (open) current?.showModal();
    else current?.close();
  }, [open]);
  const guest = upgrade?.request.mode === "guest";
  return (
    <dialog
      data-od-dialog=""
      ref={dialog}
      className="od:m-auto od:rounded-lg od:bg-(--od-color-surface) od:p-6 od:text-(--od-color-text) od:shadow-xl od:backdrop:bg-black/40"
      aria-labelledby="od-upgrade-title"
      onCancel={(event) => {
        event.preventDefault();
        billing.dismiss();
      }}
    >
      <h2 id="od-upgrade-title" className="od:text-lg od:font-semibold">
        {guest ? "Sign in to continue" : "Upgrade your plan"}
      </h2>
      {upgrade?.request.triggerLabel && <p className="od:mt-2">{upgrade.request.triggerLabel}</p>}
      <div className="od:mt-5 od:flex od:justify-end od:gap-4">
        <button type="button" onClick={billing.dismiss}>
          Cancel
        </button>
        <button type="button" onClick={billing.accept} className="od:font-semibold">
          {guest ? "Sign in" : "View plans"}
        </button>
      </div>
    </dialog>
  );
}
