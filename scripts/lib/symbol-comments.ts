import { parseSync } from "oxc-parser";

export function hasSourceMapDirective(code: string) {
  return (
    code.includes("sourceMappingURL") &&
    parseSync("artifact.js", code).comments.some((comment) =>
      /^\s*[#@]\s*sourceMappingURL=/.test(comment.value),
    )
  );
}
