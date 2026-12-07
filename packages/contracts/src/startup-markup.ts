const HTML_TAGS = new Set(["div", "span", "p", "header", "main", "section", "h1", "h2", "h3"]);
const SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "defs",
  "clippath",
]);
const COMMON_ATTRIBUTES = new Set(["class", "lang", "aria-hidden", "aria-label"]);
const SVG_ATTRIBUTES = new Set([
  "viewbox",
  "width",
  "height",
  "d",
  "points",
  "fill",
  "stroke",
  "fill-rule",
  "clip-rule",
  "stroke-width",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "transform",
]);
const SVG_INK = /^(?:[a-z]+|#[0-9a-f]{3,8})$/i;

function safeAttribute(name: string, value: string | undefined, svg: boolean) {
  if (name === "data-od-startup-content") return !value;
  if (value === undefined || value.includes("\0") || /[<&>]/.test(value)) return false;
  if (COMMON_ATTRIBUTES.has(name)) return true;
  if (!svg) return name === "role" && /^(?:status|presentation|img)$/.test(value);
  if (name === "xmlns") return value === "http://www.w3.org/2000/svg";
  if (name === "id") return /^clip[a-z0-9_-]*$/i.test(value);
  if (name === "clip-path") return /^url\(#clip[a-z0-9_-]*\)$/i.test(value);
  if (name === "fill" || name === "stroke") return SVG_INK.test(value);
  return SVG_ATTRIBUTES.has(name);
}

export function isStaticStartupHtml(html: string): boolean {
  const tag = /<(\/?)([a-z][a-z0-9]*)/iy;
  const delimiter = /[\t\n\f\r ]*(\/?)>/y;
  const attribute =
    /[\t\n\f\r ]+([a-z][a-z0-9-]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'))?/iy;
  const stack: { name: string; svg: boolean }[] = [];
  let offset = 0;

  while ((offset = html.indexOf("<", offset)) !== -1) {
    tag.lastIndex = offset;
    const token = tag.exec(html);
    if (!token) return false;
    const closing = token[1] === "/";
    const name = token[2]!.toLowerCase();
    const svg = name === "svg" || (stack.at(-1)?.svg ?? false);
    if (!(svg ? SVG_TAGS : HTML_TAGS).has(name)) return false;

    const attributes = new Set<string>();
    delimiter.lastIndex = tag.lastIndex;
    let cursor = tag.lastIndex;
    let end = delimiter.exec(html);
    if (closing && !end) return false;
    while (!end) {
      attribute.lastIndex = cursor;
      const field = attribute.exec(html);
      if (!field) return false;
      const key = field[1]!.toLowerCase();
      if (attributes.has(key) || !safeAttribute(key, field[2] ?? field[3], svg)) return false;
      attributes.add(key);
      cursor = attribute.lastIndex;
      delimiter.lastIndex = cursor;
      end = delimiter.exec(html);
    }

    const selfClosing = end[1] === "/";
    if (selfClosing && (!svg || closing)) return false;
    if (closing) {
      if (stack.pop()?.name !== name) return false;
    } else if (!selfClosing) stack.push({ name, svg });
    offset = delimiter.lastIndex;
  }
  return stack.length === 0;
}

export function isStaticStartupCss(css: string): boolean {
  if (css.includes("\0") || /[<\\]/.test(css)) return false;
  let invalidToken = false;
  const rules = css
    .replace(/\r\n?|\f/g, "\n")
    .replace(/\/\*[\s\S]*?\*\/|"[^"\n]*"|'[^'\n]*'|\/\*|["']/g, (token) => {
      if (token === "/*" || token === '"' || token === "'") invalidToken = true;
      return token.startsWith("/") ? "" : "''";
    });
  if (invalidToken || /\b(?:url|src|image|image-set|expression)\s*\(/i.test(rules)) return false;
  const allowed = new Set(["media", "supports", "container", "keyframes"]);
  const atRules = rules.matchAll(/@([a-z-]+)/gi);
  if ([...atRules].some(([, name]) => !allowed.has(name!.toLowerCase()))) return false;

  const open = new Map([
    ["{", "}"],
    ["(", ")"],
    ["[", "]"],
  ]);
  const stack: string[] = [];
  for (const bracket of rules.match(/[{}()[\]]/g) ?? []) {
    const end = open.get(bracket);
    if (end) stack.push(end);
    else if (stack.pop() !== bracket) return false;
  }
  return stack.length === 0 && hasScopedRules(rules);
}

const STARTUP_SELECTOR =
  /^(?:\[data-[a-z-]+=''][\t\n ]+)*(?:\[data-od-startup(?:='')?\]|:where\(\[data-od-startup(?:='')?\]\))(?=$|[\t\n .#:>[])/i;

function isScopedSelector(selector: string) {
  if (!STARTUP_SELECTOR.test(selector.trim())) return false;
  let depth = 0;
  for (const symbol of selector.match(/[()[\]+~]/g) ?? []) {
    if (symbol === "(" || symbol === "[") depth += 1;
    else if (symbol === ")" || symbol === "]") depth -= 1;
    else if (depth === 0) return false;
  }
  return true;
}

function hasScopedRules(css: string) {
  const blocks: ("group" | "keyframes" | "declarations")[] = [];
  let start = 0;
  for (const token of css.matchAll(/[{};]/g)) {
    const active = blocks.at(-1);
    const symbol = token[0];
    if (symbol === ";") {
      if (active !== "declarations") return false;
      continue;
    }
    const rule = css.slice(start, token.index).trim();
    start = token.index + 1;
    if (symbol === "}") {
      blocks.pop();
      if (active !== "declarations" && rule) return false;
      continue;
    }
    if (active === "declarations") return false;
    if (active === "keyframes") {
      if (!rule.split(",").every((step) => /^(?:from|to|\d+(?:\.\d+)?%)$/i.test(step.trim()))) {
        return false;
      }
      blocks.push("declarations");
    } else if (/^@keyframes[\t\n ]/i.test(rule)) blocks.push("keyframes");
    else if (/^@(?:media|supports|container)[\t\n (]/i.test(rule)) blocks.push("group");
    else if (rule.split(",").every(isScopedSelector)) {
      blocks.push("declarations");
    } else return false;
  }
  return !css.slice(start).trim();
}
