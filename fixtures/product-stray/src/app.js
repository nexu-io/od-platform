// A counter-example: stray breaks the contract on purpose. A product renders inside its mount
// element only (contract §4, rule 5); stray also puts a toast into document.body, as a portal
// into the body would, and removes it in unmount(). The shell sees only the mount element, so
// a node outside it goes away only through the product's unmount(): the browser tests check
// that the shell calls it. No real product may do this; alpha keeps its portal inside.
/** @type {import("@opendesignai/contracts").ProductMount} */
export function mount(el) {
  const title = document.createElement("h1");
  title.dataset.testid = "stray-title";
  title.textContent = "Stray home";
  el.append(title);
  const toast = document.createElement("div");
  toast.dataset.testid = "stray-toast";
  toast.textContent = "stray toast, outside the mount element";
  document.body.append(toast);
  console.log("[stray] mounted");
  return {
    unmount() {
      toast.remove();
      el.replaceChildren();
      console.log("[stray] unmounted");
    },
  };
}
