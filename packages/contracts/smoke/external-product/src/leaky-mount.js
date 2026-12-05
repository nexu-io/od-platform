// A product that breaks the contract in every way the check knows about.
/** @type {import("@opendesignai/contracts").ProductMount} */
export function mount(el, ctx) {
  el.textContent = "leaky";
  const preflight = document.createElement("style");
  preflight.textContent = "*, ::before, ::after { box-sizing: border-box } body { margin: 0 }";
  document.head.append(preflight);
  document.title = "Leaky Product";
  document.documentElement.lang = "zh-CN";
  const toast = document.createElement("div");
  toast.id = "leaky-toast";
  document.body.append(toast);
  ctx.bridge.subscribe("session@1", "accountChanged", () => {});
  void ctx.bridge.invoke("billing@1", "openUpgrade", { mode: "upgrade", hookId: "leaky" });
  return { unmount() {} };
}
