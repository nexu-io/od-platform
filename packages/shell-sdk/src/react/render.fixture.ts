/** Renders React trees into happy-dom for the adapter tests, waiting for effects with `act`. */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export interface Rendered {
  element: HTMLElement;
  rerender(node: ReactNode): Promise<void>;
  unmount(): Promise<void>;
}

export async function render(node: ReactNode): Promise<Rendered> {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(node));
  return {
    element,
    rerender: (next) => act(async () => root.render(next)),
    unmount: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

/** Runs `step` inside `act` and lets pending promises (bridge calls, loads) settle. */
export async function settle(step: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await step();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
