// mount() renders a little, then fails: the shell must show a notice in delta's route, remove
// what delta rendered, and keep every other product working.
/** @type {import("@opendesignai/contracts").ProductMount} */
export async function mount(el) {
  el.textContent = "delta is starting";
  await new Promise((resolve) => setTimeout(resolve, 10));
  throw new Error("delta failed on purpose");
}
