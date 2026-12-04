/**
 * Finds style rules that reach outside a product's root: selectors on `html`, `body` or
 * `:root`, and selectors made only of type, universal and pseudo selectors (`*`, `h1`,
 * `::selection`), which is what a global preflight looks like.
 *
 * A selector counts as scoped when it contains a class, id, attribute or nesting (`&`)
 * selector outside `:not()`, or when it sits inside `@scope`. This is a heuristic: it reads
 * CSS text, not the cascade.
 */

const RECURSE_AT_RULES = new Set(["media", "supports", "layer", "container", "starting-style"]);

interface Block {
  prelude: string;
  body: string | null;
}

export function findGlobalSelectors(css: string): string[] {
  const found: string[] = [];
  scanRules(stripComments(css), found);
  return found;
}

function scanRules(css: string, found: string[]): void {
  for (const block of splitBlocks(css)) {
    const prelude = block.prelude.trim();
    if (block.body === null || prelude === "") continue;
    if (prelude.startsWith("@")) {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
      if (RECURSE_AT_RULES.has(name)) scanRules(block.body, found);
      if (name === "scope") {
        const root = /^@scope\s*\(([^)]*)\)/i.exec(prelude)?.[1];
        if (root !== undefined && isGlobalSelector(root)) found.push(prelude);
      }
      continue;
    }
    for (const selector of splitSelectorList(prelude)) {
      if (isGlobalSelector(selector)) found.push(selector);
    }
  }
}

export function isGlobalSelector(selector: string): boolean {
  const text = selector.replace(/\[[^\]]*\]/g, "[]").trim();
  if (text === "") return false;
  if (/(^|[\s>+~,(])(html|body)(?=$|[\s>+~.#:[),])/i.test(text) || /:root\b/i.test(text)) {
    return true;
  }
  const withoutNegations = removeNegations(text);
  return !/[.#[&]|:host\b/.test(withoutNegations);
}

function removeNegations(selector: string): string {
  let result = "";
  let index = 0;
  while (index < selector.length) {
    if (selector.slice(index, index + 5).toLowerCase() === ":not(") {
      let depth = 1;
      index += 5;
      while (index < selector.length && depth > 0) {
        if (selector[index] === "(") depth += 1;
        if (selector[index] === ")") depth -= 1;
        index += 1;
      }
      continue;
    }
    result += selector[index];
    index += 1;
  }
  return result;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Splits CSS into top-level blocks, skipping strings and `;`-terminated statements. */
function splitBlocks(css: string): Block[] {
  const blocks: Block[] = [];
  let prelude = "";
  let index = 0;
  while (index < css.length) {
    const char = css[index] ?? "";
    if (char === '"' || char === "'") {
      const end = skipString(css, index);
      prelude += css.slice(index, end);
      index = end;
    } else if (char === ";") {
      prelude = "";
      index += 1;
    } else if (char === "{") {
      const end = matchBrace(css, index);
      blocks.push({ prelude, body: css.slice(index + 1, end) });
      prelude = "";
      index = end + 1;
    } else {
      prelude += char;
      index += 1;
    }
  }
  return blocks;
}

function skipString(css: string, start: number): number {
  const quote = css[start];
  let index = start + 1;
  while (index < css.length && css[index] !== quote) {
    index += css[index] === "\\" ? 2 : 1;
  }
  return index + 1;
}

function matchBrace(css: string, open: number): number {
  let depth = 0;
  let index = open;
  while (index < css.length) {
    const char = css[index];
    if (char === '"' || char === "'") {
      index = skipString(css, index);
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return css.length;
}

function splitSelectorList(prelude: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of prelude) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      selectors.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") selectors.push(current.trim());
  return selectors;
}
