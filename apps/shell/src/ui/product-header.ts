export type ProductHeader = {
  product: string;
  brand: HTMLElement;
  actions: HTMLElement;
  main: HTMLElement | undefined;
  focusTarget: HTMLElement | undefined;
};

export function connectProductHeader(
  root: HTMLElement,
  product: string,
  publish: (header: ProductHeader | null) => void,
) {
  let current: ProductHeader | null = null;
  const read = () => {
    const brand = root.querySelector<HTMLElement>('[data-od-header-slot="brand"]');
    const actions = root.querySelector<HTMLElement>('[data-od-header-slot="actions"]');
    if (brand && actions) {
      const main = Array.from(root.querySelectorAll<HTMLElement>('main, [role="main"]')).find(
        (landmark) => !landmark.closest("[hidden], [inert]"),
      );
      const focusTarget = main ?? root.querySelector<HTMLElement>("[data-od-content]") ?? undefined;
      if (
        current?.brand === brand &&
        current.actions === actions &&
        current.main === main &&
        current.focusTarget === focusTarget
      )
        return;
      current = { product, brand, actions, main, focusTarget };
    } else {
      if (!current) return;
      current = null;
    }
    publish(current);
  };
  const observer = new MutationObserver(read);
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ["hidden", "inert"] });
  read();
  return () => {
    observer.disconnect();
    if (current) publish(null);
  };
}
