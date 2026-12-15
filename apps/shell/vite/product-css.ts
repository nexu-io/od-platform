import { transform, type Selector } from "lightningcss";
import { scanCss } from "../../../packages/contracts/src/testing/css-scan.ts";

function rooted(selector: Selector, product: string): boolean {
  let found = false;
  for (const part of selector) {
    if (part.type === "combinator")
      return found && ["child", "descendant", "pseudo-element"].includes(part.value);
    if (
      part.type === "pseudo-class" &&
      part.kind === "where" &&
      part.selectors.length > 0 &&
      part.selectors.every((branch) => rooted(branch, product))
    )
      found = true;
    if (part.type !== "attribute" || part.namespace || part.name !== "data-od-product") continue;
    const match = part.operation;
    if (
      match?.operator === "equal" &&
      match.value === product &&
      match.caseSensitivity !== "ascii-case-insensitive"
    )
      found = true;
  }
  return found;
}

export function assertProductCss(filename: string, code: Uint8Array, product: string): void {
  const result = transform({
    filename,
    code,
    errorRecovery: false,
    visitor: {
      Rule: {
        style({ value }) {
          if (!value.selectors.every((selector) => rooted(selector, product)))
            throw new Error(`CSS must be anchored to ${product} in ${filename}`);
        },
      },
    },
  });
  const scan = scanCss(new TextDecoder().decode(code), product);
  const problem = result.warnings[0]?.message ?? scan.warnings[0] ?? scan.findings[0];
  if (problem !== undefined) throw new Error(`Invalid product CSS in ${filename}: ${problem}`);
}
