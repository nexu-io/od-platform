import { useState } from "react";
import type { ProductViewProps } from "@opendesignai/contracts";

export function View({ data }: ProductViewProps) {
  const [count, setCount] = useState(0);
  const title = typeof data === "string" ? data : "Alpha";
  return (
    <section data-testid="alpha-stream-preview">
      <a href="/alpha">{title}</a>
      <button type="button" onClick={() => setCount((current) => current + 1)}>
        Alpha count {count}
      </button>
    </section>
  );
}
