import type { Selector } from "lightningcss-wasm";

export function anchored(selector: Selector, product: string): boolean {
  const firstCombinator = selector.findIndex((part) => part.type === "combinator");
  const first = firstCombinator === -1 ? selector : selector.slice(0, firstCombinator);
  const relation = selector[firstCombinator];
  if (
    relation?.type === "combinator" &&
    !["child", "descendant", "pseudo-element"].includes(relation.value)
  )
    return false;
  return first.some((part) =>
    part.type === "pseudo-class" && part.kind === "where"
      ? part.selectors.length > 0 && part.selectors.every((branch) => anchored(branch, product))
      : part.type === "attribute" &&
        part.name === "data-od-product" &&
        !part.namespace &&
        part.operation?.operator === "equal" &&
        part.operation.value === product &&
        part.operation.caseSensitivity !== "ascii-case-insensitive",
  );
}
