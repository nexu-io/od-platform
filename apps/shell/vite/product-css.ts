import { anchored } from "../../../packages/dev-runtime/src/cli/product-root.ts";
import { transform } from "lightningcss";
import { scanCss } from "../../../packages/contracts/src/testing/css-scan.ts";

export function assertProductCss(filename: string, code: Uint8Array, product: string): void {
  const result = transform({
    filename,
    code,
    errorRecovery: false,
    visitor: {
      Rule: {
        style({ value }) {
          if (!value.selectors.every((selector) => anchored(selector, product)))
            throw new Error(`CSS must be anchored to ${product} in ${filename}`);
        },
      },
    },
  });
  const scan = scanCss(new TextDecoder().decode(code), product);
  const problem = result.warnings[0]?.message ?? scan.warnings[0] ?? scan.findings[0];
  if (problem !== undefined) throw new Error(`Invalid product CSS in ${filename}: ${problem}`);
}
