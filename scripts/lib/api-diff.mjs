// Pure functions behind scripts/check-api.mjs. They read declaration files (`.d.ts`, as
// tsdown builds them or as an API snapshot stores them) and decide whether one API breaks
// consumers of another. No I/O here, so the rules are unit-tested (api-diff.test.mjs).
//
// An API is the set of names an entry point exports. Each name maps to the declarations
// behind it, compared without comments and whitespace. Against a published base:
// - a name that disappears is breaking;
// - a declaration that changes is breaking, except for additions that cannot break anyone:
//   a new optional member (`name?:`) in an object type or interface, at any depth, and a new
//   optional trailing parameter of a function;
// - a new required member is breaking: old products or hosts do not provide it.
// Names that only exist in the current API are additions.

/**
 * @typedef {{ exported: string, local: string, from?: string }} ExportItem
 * @typedef {{
 *   kind: "import" | "export-list" | "export-all" | "declaration" | "other",
 *   text: string,
 *   code: string,
 *   name?: string,
 *   exported?: boolean,
 *   items?: ExportItem[],
 *   from?: string,
 * }} Statement
 */

const STATEMENT_HEAD =
  /^(export\s+)?(declare\s+)?(?:abstract\s+)?(?:async\s+)?(const\s+enum|function\*?|const|let|var|type|interface|class|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/;
const BLOCK_HEAD =
  /^(export\s+)?(declare\s+)?(?:abstract\s+)?(?:const\s+)?(interface|class|enum|namespace|module|global)\b/;

/** Splits declaration text into top-level statements, each with its leading comments. */
export function splitStatements(text) {
  /** @type {Statement[]} */
  const statements = [];
  let index = 0;
  let start = -1; // start of the current statement, including its leading comments
  let codeStart = -1; // first character of code in the current statement
  let depth = 0;
  const close = (end) => {
    const raw = text.slice(start, end);
    statements.push(classify(raw.trim(), raw.slice(codeStart - start)));
    start = -1;
    codeStart = -1;
    depth = 0;
  };
  while (index < text.length) {
    const char = text[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (start === -1) start = index;
    if (char === "/" && (text[index + 1] === "/" || text[index + 1] === "*")) {
      index = skipComment(text, index);
      continue;
    }
    if (codeStart === -1) codeStart = index;
    if (char === '"' || char === "'" || char === "`") {
      index = skipString(text, index);
      continue;
    }
    if (char === "{" || char === "(" || char === "[") depth += 1;
    if (char === "}" || char === ")" || char === "]") depth -= 1;
    index += 1;
    if (depth !== 0) continue;
    if (char === ";") close(index);
    else if (char === "}" && BLOCK_HEAD.test(stripComments(text.slice(codeStart, index)).trim())) {
      close(index);
    }
  }
  if (start !== -1 && codeStart !== -1) close(text.length);
  return statements;
}

function classify(text, codeText) {
  const code = canonical(codeText);
  if (/^import\b/.test(code)) return { kind: "import", text, code };
  const all = /^export\*(?:as [\w$]+ )?from("[^"]*"|'[^']*')$/.exec(code);
  if (all) return { kind: "export-all", text, code, from: unquote(all[1]) };
  const list = /^export(?: type)?\{(.*)\}(?:from("[^"]*"|'[^']*'))?$/.exec(code);
  if (list) {
    const from = list[2] ? unquote(list[2]) : undefined;
    const items = list[1]
      .split(",")
      .filter(Boolean)
      .map((item) => {
        const [local = "", exported = local] = item.replace(/^type /, "").split(" as ");
        return from ? { exported, local, from } : { exported, local };
      });
    return { kind: "export-list", text, code, items };
  }
  const head = STATEMENT_HEAD.exec(stripComments(codeText).trim());
  if (head) {
    return {
      kind: "declaration",
      text,
      code: canonical(
        stripComments(codeText)
          .trim()
          .replace(/^export\s+/, "")
          .replace(/^declare\s+/, ""),
      ),
      name: baseName(head[4]),
      exported: Boolean(head[1]),
    };
  }
  return { kind: "other", text, code };
}

/**
 * The API of one entry point: exported name → canonical declarations behind it. Local
 * (non-exported) declarations are included as `(local) Name`, because exported types can
 * refer to them.
 *
 * @param {string} text the entry's declarations, possibly concatenated from several files
 * @returns {Map<string, string[]>}
 */
export function apiOf(text) {
  const statements = splitStatements(text);
  /** @type {Map<string, string[]>} */
  const locals = new Map();
  /** @type {Map<string, { from: string, name: string }>} */
  const imports = new Map();
  for (const statement of statements) {
    if (statement.kind === "declaration" && statement.name) {
      locals.set(statement.name, [...(locals.get(statement.name) ?? []), statement.code]);
    }
    if (statement.kind === "import") {
      for (const binding of importBindings(statement.code)) imports.set(binding.local, binding);
    }
  }
  /** @type {Map<string, string[]>} */
  const api = new Map();
  const exportedLocals = new Set();
  for (const statement of statements) {
    if (statement.kind === "declaration" && statement.name && statement.exported) {
      api.set(statement.name, locals.get(statement.name) ?? []);
      exportedLocals.add(statement.name);
    } else if (statement.kind === "export-list") {
      for (const item of statement.items ?? []) {
        const local = baseName(item.local);
        const imported = imports.get(local);
        exportedLocals.add(local);
        api.set(
          baseName(item.exported),
          item.from
            ? [`re-export ${item.local} from "${item.from}"`]
            : imported
              ? [`re-export ${imported.name} from "${imported.from}"`]
              : (locals.get(local) ?? [`unresolved ${local}`]),
        );
      }
    } else if (statement.kind === "export-all") {
      api.set(`* from "${statement.from}"`, [statement.code]);
    } else if (statement.kind === "other") {
      api.set(`(statement) ${statement.code}`, [statement.code]);
    }
  }
  for (const [name, codes] of locals) {
    if (!exportedLocals.has(name)) api.set(`(local) ${name}`, codes);
  }
  return api;
}

function importBindings(code) {
  const match = /^import(?: type)?\{(.*)\}from("[^"]*"|'[^']*')$/.exec(code);
  if (!match) return [];
  const from = unquote(match[2]);
  return match[1]
    .split(",")
    .filter(Boolean)
    .map((item) => {
      const [name = "", local = name] = item.replace(/^type /, "").split(" as ");
      return { local: baseName(local), name: baseName(name), from };
    });
}

/**
 * Changes from `base` to `current` that break consumers, and the names `current` adds.
 *
 * @param {Map<string, string[]>} base
 * @param {Map<string, string[]>} current
 * @returns {{ breaking: string[], added: string[] }}
 */
export function compareApis(base, current) {
  const breaking = [];
  for (const [name, baseCodes] of base) {
    const currentCodes = current.get(name);
    if (!currentCodes) {
      breaking.push(`${name}: removed`);
      continue;
    }
    const unmatchedCurrent = currentCodes.filter((code) => !baseCodes.includes(code));
    const unmatchedBase = baseCodes.filter((code) => !currentCodes.includes(code));
    unmatchedBase.forEach((code, index) => {
      const counterpart = unmatchedCurrent[index];
      if (counterpart === undefined) breaking.push(`${name}: a declaration was removed`);
      else breaking.push(...compareDeclarations(name, code, counterpart));
    });
  }
  const added = [...current.keys()].filter((name) => !base.has(name));
  return { breaking, added };
}

/** Problems that make `after` incompatible with `before` (both canonical declarations). */
function compareDeclarations(name, before, after) {
  if (before === after) return [];
  const objectBefore = objectShape(before);
  const objectAfter = objectShape(after);
  if (objectBefore && objectAfter) {
    if (objectBefore.head !== objectAfter.head) return [`${name}: declaration changed`];
    return compareMembers(name, objectBefore.body, objectAfter.body);
  }
  const fnBefore = functionShape(before);
  const fnAfter = functionShape(after);
  if (fnBefore && fnAfter) return compareFunctions(name, fnBefore, fnAfter);
  return [`${name}: declaration changed`];
}

function compareMembers(path, before, after) {
  const problems = [];
  const membersBefore = members(before);
  const membersAfter = members(after);
  for (const [key, member] of membersBefore) {
    const counterpart = membersAfter.get(key);
    if (!counterpart) {
      problems.push(`${path}.${key}: removed`);
      continue;
    }
    if (counterpart.code === member.code) continue;
    const innerBefore = member.objectType;
    const innerAfter = counterpart.objectType;
    if (innerBefore !== null && innerAfter !== null && member.prefix === counterpart.prefix) {
      problems.push(...compareMembers(`${path}.${key}`, innerBefore, innerAfter));
    } else {
      problems.push(`${path}.${key}: changed (${member.code} → ${counterpart.code})`);
    }
  }
  for (const [key, member] of membersAfter) {
    if (!membersBefore.has(key) && !member.optional) {
      problems.push(`${path}.${key}: added as required (${member.code}); make it optional`);
    }
  }
  return problems;
}

function compareFunctions(name, before, after) {
  if (before.head !== after.head || before.returns !== after.returns) {
    return [`${name}: signature changed`];
  }
  const problems = [];
  before.params.forEach((param, index) => {
    if (after.params[index] !== param) problems.push(`${name}: parameter ${index + 1} changed`);
  });
  for (const param of after.params.slice(before.params.length)) {
    if (!/^(?:\.\.\.|[\w$]+\?:)/.test(param)) {
      problems.push(`${name}: required parameter added (${param})`);
    }
  }
  return problems;
}

/** `interface X<…> extends Y { … }` or `type X<…> = { … }`: the part before `{` and the body. */
function objectShape(code) {
  const open = indexAtDepth(code, "{");
  if (open === -1) return null;
  const head = code.slice(0, open);
  if (!/^(?:interface|class)\b/.test(head) && !/^type\b.*=$/.test(head)) return null;
  const end = matching(code, open);
  if (end === -1 || code.slice(end + 1).replace(/;$/, "") !== "") return null;
  return { head, body: code.slice(open + 1, end) };
}

function functionShape(code) {
  if (!/^function\b/.test(code)) return null;
  const open = indexAtDepth(code, "(");
  const end = open === -1 ? -1 : matching(code, open);
  if (end === -1) return null;
  return {
    head: code.slice(0, open),
    params: splitAtDepth(code.slice(open + 1, end), ","),
    returns: code.slice(end + 1).replace(/;$/, ""),
  };
}

/**
 * Members of an object type body, keyed by property or method name. `objectType` is the
 * body of the member's type when that type is a plain object literal, for recursion.
 */
function members(body) {
  const result = new Map();
  for (const code of splitAtDepth(body, ";", ",")) {
    const match =
      /^((?:readonly )?(?:get |set )?)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\w$]+)(\?)?([:(<])/.exec(
        code,
      );
    let key = match ? match[2] : code;
    let suffix = 2;
    while (result.has(key)) key = `${match ? match[2] : code}#${suffix++}`;
    const type = match && match[4] === ":" ? code.slice(match[0].length) : null;
    const objectType =
      type !== null && type.startsWith("{") && matching(type, 0) === type.length - 1
        ? type.slice(1, -1)
        : null;
    result.set(key, {
      code,
      optional: Boolean(match?.[3]),
      prefix: match ? `${match[1]}${match[3] ?? ""}` : code,
      objectType,
    });
  }
  return result;
}

/**
 * Comments removed, whitespace kept only between words, trailing separators and leading
 * union bars dropped, and bundler renames (`Foo$1`) undone. Formatting then cannot change it.
 */
function canonical(code) {
  const tokens = tokenize(stripComments(code));
  const kept = [];
  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    const previous = kept.at(-1);
    // Trailing separators: `a, b,)`, `{ a: string; }`, and the statement's final `;`.
    if ((token === "," || token === ";") && (next === undefined || /^[)\]}>]$/.test(next))) return;
    // A leading bar of a union printed one member per line: `type A =\n  | "x"\n  | "y"`.
    if (
      (token === "|" || token === "&") &&
      (previous === undefined || /^(?:[=(<,:[{|&?]|=>)$/.test(previous))
    ) {
      return;
    }
    kept.push(token);
  });
  let out = "";
  let previous = "";
  for (const token of kept) {
    const word = /^[\w$]/.test(token);
    if (word && /[\w$]$/.test(previous)) out += " ";
    out += word ? baseName(token) : token;
    previous = token;
  }
  return out;
}

function tokenize(code) {
  const tokens = [];
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '"' || char === "'" || char === "`") {
      const end = skipString(code, index);
      tokens.push(code.slice(index, end));
      index = end;
    } else if (/[\w$]/.test(char)) {
      const match = /^[\w$]+/.exec(code.slice(index));
      tokens.push(match[0]);
      index += match[0].length;
    } else if (code.startsWith("=>", index) || code.startsWith("...", index)) {
      const token = code.startsWith("=>", index) ? "=>" : "...";
      tokens.push(token);
      index += token.length;
    } else {
      tokens.push(char);
      index += 1;
    }
  }
  return tokens;
}

function stripComments(code) {
  let out = "";
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    if (char === "/" && (code[index + 1] === "/" || code[index + 1] === "*")) {
      index = skipComment(code, index);
      out += " ";
    } else if (char === '"' || char === "'" || char === "`") {
      const end = skipString(code, index);
      out += code.slice(index, end);
      index = end;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

function skipComment(text, index) {
  if (text[index + 1] === "/") {
    const end = text.indexOf("\n", index);
    return end === -1 ? text.length : end + 1;
  }
  const end = text.indexOf("*/", index + 2);
  return end === -1 ? text.length : end + 2;
}

/** Index just past the string or template literal that starts at `index`. */
function skipString(text, index) {
  const quote = text[index];
  let cursor = index + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") cursor += 2;
    else if (char === quote) return cursor + 1;
    else if (quote === "`" && char === "$" && text[cursor + 1] === "{") {
      cursor = matching(text, cursor + 1) + 1 || text.length;
    } else cursor += 1;
  }
  return text.length;
}

/** Index of the bracket that closes the one at `open` (any of `{([<`); -1 when unbalanced. */
function matching(text, open) {
  let depth = 0;
  let index = open;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipString(text, index);
      continue;
    }
    if (isOpening(text, index)) depth += 1;
    else if (isClosing(text, index)) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function indexAtDepth(text, wanted) {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipString(text, index) - 1;
      continue;
    }
    if (depth === 0 && char === wanted) return index;
    if (isOpening(text, index)) depth += 1;
    else if (isClosing(text, index)) depth -= 1;
  }
  return -1;
}

function splitAtDepth(text, ...separators) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipString(text, index) - 1;
      continue;
    }
    if (isOpening(text, index)) depth += 1;
    else if (isClosing(text, index)) depth -= 1;
    else if (depth === 0 && separators.includes(char)) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.filter((part) => part !== "");
}

// In declarations `<` and `>` only bracket type arguments; `=>` is the arrow.
function isOpening(text, index) {
  return "{([<".includes(text[index]);
}

function isClosing(text, index) {
  return "})]".includes(text[index]) || (text[index] === ">" && text[index - 1] !== "=");
}

function baseName(name) {
  return name.replace(/\$\d+$/, "");
}

function unquote(literal) {
  return literal.slice(1, -1);
}
