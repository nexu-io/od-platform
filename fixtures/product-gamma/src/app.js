// Never mounted: gamma requires models@1, which the B2a shell does not offer, so negotiation
// refuses it and its route shows a notice.
/** @type {import("@open-design/contracts").ProductMount} */
export function mount(el) {
  el.textContent = "gamma should not have been mounted";
  return { unmount: () => el.replaceChildren() };
}
