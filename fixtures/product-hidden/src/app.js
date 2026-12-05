// Never mounted: hidden is part of the shell's build (e2e/composition.json) but has no service
// URL in the registry (e2e/registry.json), so the shell gives it no route and no navigation.
/** @type {import("@opendesignai/contracts").ProductMount} */
export function mount(el) {
  el.textContent = "hidden should not have been mounted";
  console.log("[hidden] mounted");
  return { unmount: () => el.replaceChildren() };
}
