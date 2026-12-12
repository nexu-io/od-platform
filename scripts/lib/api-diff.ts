// Pure functions behind scripts/check-api.ts. They read declaration files (`.d.ts`, as
// tsdown builds them or as an API snapshot stores them) and decide whether one API breaks
// consumers of another. No I/O here, so the rules are unit-tested (api-diff.test.ts).
//
// An API is the set of names an entry point exports. Each name maps to the declarations
// behind it, compared without comments and whitespace, with the members of every union sorted
// (so reordering a union changes nothing). Against a published base:
// - a name that disappears is breaking;
// - a declaration that changes is breaking, except for additions that cannot break anyone:
//   a new optional member (`name?:`) in an object type or interface, at any depth, a new
//   optional trailing parameter of a function, of an interface method or of a property whose
//   type is a function type, and a new member of a union listed in `WIDENABLE_UNIONS`;
// - a new required member is breaking unless it is a new key of an extensible registry.
// Names that only exist in the current API are additions.
//
// "At any depth" follows the properties of object types: a property whose type is an object
// literal, or an array of one (`{ … }[]`, `readonly { … }[]`, `Array<{ … }>`,
// `ReadonlyArray<{ … }>`, arrays of arrays), is compared member by member, the element of an
// array like any other object literal (reported as `Name.list[].member`). The array must keep
// its form: `{ … }[]` becoming `readonly { … }[]` or `Array<{ … }>` is a change. A property is
// compared the same way whether products or the shell provide it (a capability's `params` or
// its `result`): either side may be older than the other, which is why only optional members
// may be added. Any other type is compared as written, so a new optional member inside it is a
// change: a union such as `{ … } | null`, and the parameters and return type of a function or
// method (inputs included). A named type (`Entry[]`) changes through its own declaration, which
// these rules cover.
//
// A method of an interface or object type (`add(x: T): void`) and a property whose type is a
// function type (`onChange: (x: T) => void`, `<T>(…) => …`) are compared like a function, at
// any depth: a new optional parameter (`name?:`) or a rest parameter of an array type at the
// end is an addition; a new required parameter, a new rest parameter of any other type (a tuple
// such as `...args: [at: number]` can require arguments), a changed or removed parameter,
// changed type parameters and a changed return type break. The member keeps its form (method
// or property, optional or not, readonly or not). Of an overloaded method or function, only the
// last overload may gain parameters: a new optional one on an earlier overload can take calls
// that a later overload answered.
// Function types elsewhere are compared as written: in a union, as an array element, as a
// parameter or a return type; so are construct signatures, accessors, and the methods and
// properties of function type declared in a class body.

/**
 * Output unions that may gain members within a major: values the shell hands to products, for
 * which docs/contract.md tells products how to treat a value they do not know. The fallback is
 * keyed by entry point and name. A removed member still breaks.
 * Every other union is closed: widening it is a breaking change, because a product or host
 * written against the old members has no rule for the new one.
 */
export const WIDENABLE_UNIONS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  [
    "@opendesignai/contracts",
    new Map([
      ["HostErrorCode", '"INTERNAL_ERROR"'],
      ["RuntimeMode", '"web"'],
      ["SessionState", '"unavailable"'],
    ]),
  ],
  ["@opendesignai/contracts/testing", new Map([["CheckId", '"unknown"']])],
]);

const EXTENSIBLE_REGISTRIES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["@opendesignai/contracts", new Set(["CapabilityRegistry"])],
]);

type ExportItem = { exported: string; local: string; from?: string };
type Statement = {
  kind: "import" | "export-list" | "export-all" | "declaration" | "other";
  text: string;
  code: string;
  name?: string;
  exported?: boolean;
  items?: ExportItem[];
  from?: string;
};
type Signature = { head: string; params: string[]; returns: string };
type Member = {
  code: string;
  optional: boolean;
  prefix: string;
  type: string | null;
  method: string | null;
};
export type Api = Map<string, string[]>;
const apiSources = new WeakMap<Api, string>();

export function apiText(api: Api) {
  return apiSources.get(api);
}

const STATEMENT_HEAD =
  /^(export\s+)?(declare\s+)?(?:abstract\s+)?(?:async\s+)?(const\s+enum|function\*?|const|let|var|type|interface|class|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/;
const BLOCK_HEAD =
  /^(export\s+)?(declare\s+)?(?:abstract\s+)?(?:const\s+)?(interface|class|enum|namespace|module|global)\b/;

/** Splits declaration text into top-level statements, each with its leading comments. */
export function splitStatements(text: string) {
  const statements: Statement[] = [];
  let index = 0;
  let start = -1; // start of the current statement, including its leading comments
  let codeStart = -1; // first character of code in the current statement
  let depth = 0;
  const close = (end: number) => {
    const raw = text.slice(start, end);
    statements.push(classify(raw.trim(), raw.slice(codeStart - start)));
    start = -1;
    codeStart = -1;
    depth = 0;
  };
  while (index < text.length) {
    const char = text.charAt(index);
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
    if (isOpening(text, index)) depth += 1;
    else if (isClosing(text, index)) depth -= 1;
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

function classify(text: string, codeText: string): Statement {
  const code = canonical(codeText);
  if (/^import\b/.test(code)) return { kind: "import", text, code };
  const all = /^export\*(?:as [\w$]+ )?from("[^"]*"|'[^']*')$/.exec(code);
  if (all) return { kind: "export-all", text, code, from: unquote(all[1]!) };
  const list = /^export(?: type)?\{(.*)\}(?:from("[^"]*"|'[^']*'))?$/.exec(code);
  if (list) {
    const from = list[2] ? unquote(list[2]) : undefined;
    const items = list[1]!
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
      name: baseName(head[4]!),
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
 * @param text the entry's declarations, possibly concatenated from several files
 */
export function apiOf(text: string): Api {
  const statements = splitStatements(text);
  const locals: Api = new Map();
  const imports = new Map<string, { from: string; name: string }>();
  for (const statement of statements) {
    if (statement.kind === "declaration" && statement.name) {
      locals.set(statement.name, [...(locals.get(statement.name) ?? []), statement.code]);
    }
    if (statement.kind === "import") {
      for (const binding of importBindings(statement.code)) imports.set(binding.local, binding);
    }
  }
  const api: Api = new Map();
  apiSources.set(api, text);
  const exportedLocals = new Set<string>();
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

function importBindings(code: string) {
  const match = /^import(?: type)?\{(.*)\}from("[^"]*"|'[^']*')$/.exec(code);
  if (!match) return [];
  const from = unquote(match[2]!);
  return match[1]!
    .split(",")
    .filter(Boolean)
    .map((item) => {
      const [name = "", local = name] = item.replace(/^type /, "").split(" as ");
      return { local: baseName(local), name: baseName(name), from };
    });
}

/**
 * Changes from `base` to `current` that break consumers, the names `current` adds, and the
 * unions in `WIDENABLE_UNIONS` that gained members.
 */
export function compareApis(base: Api, current: Api, entry: string) {
  const breaking: string[] = [];
  const widened: string[] = [];
  const openUnions = WIDENABLE_UNIONS.get(entry);
  const extensibleRegistries = EXTENSIBLE_REGISTRIES.get(entry);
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
      const fallback = openUnions?.get(name);
      const union =
        counterpart === undefined || fallback === undefined
          ? null
          : compareUnion(name, code, counterpart);
      if (counterpart === undefined) breaking.push(`${name}: a declaration was removed`);
      else if (union === null) {
        const last = baseCodes.at(-1) === code && currentCodes.at(-1) === counterpart;
        const allowRequiredKeys = extensibleRegistries?.has(name) ?? false;
        breaking.push(...compareDeclarations(name, code, counterpart, last, allowRequiredKeys));
      } else if (union.removed.length > 0) {
        breaking.push(`${name}: members removed (${union.removed.join(" | ")})`);
      } else {
        widened.push(
          `${name}: members added (${union.added.join(" | ")}); products treat unknown members as ${fallback}`,
        );
      }
    });
  }
  const added = [...current.keys()].filter((name) => !base.has(name));
  return { breaking, added, widened };
}

/**
 * Members a union lost and gained, when both declarations are `type Name = A | B …`.
 */
function compareUnion(name: string, before: string, after: string) {
  const prefix = `type ${name}=`;
  if (!before.startsWith(prefix) || !after.startsWith(prefix)) return null;
  const membersBefore = splitAtDepth(before.slice(prefix.length), "|");
  const membersAfter = splitAtDepth(after.slice(prefix.length), "|");
  return {
    removed: membersBefore.filter((member) => !membersAfter.includes(member)),
    added: membersAfter.filter((member) => !membersBefore.includes(member)),
  };
}

/**
 * Problems that make `after` incompatible with `before` (both canonical declarations).
 * `additions`: whether a function may gain trailing parameters (not for an overload before the
 * last, see `isLastOverload`).
 */
function compareDeclarations(
  name: string,
  before: string,
  after: string,
  additions: boolean,
  allowRequiredKeys: boolean,
) {
  if (before === after) return [];
  const objectBefore = objectShape(before);
  const objectAfter = objectShape(after);
  if (objectBefore && objectAfter) {
    if (objectBefore.head !== objectAfter.head) return [`${name}: declaration changed`];
    const signatures = !/^class\b/.test(objectBefore.head);
    return compareMembers(name, objectBefore.body, objectAfter.body, signatures, allowRequiredKeys);
  }
  const fnBefore = functionShape(before);
  const fnAfter = functionShape(after);
  if (fnBefore && fnAfter) return compareFunctions(name, fnBefore, fnAfter, additions);
  return [`${name}: declaration changed`];
}

/**
 * Problems between two object type bodies. `signatures`: whether methods and properties of
 * function type compare like functions (not for the members of a class).
 */
function compareMembers(
  path: string,
  before: string,
  after: string,
  signatures = true,
  allowRequiredKeys = false,
): string[] {
  const problems: string[] = [];
  const membersBefore = members(before);
  const membersAfter = members(after);
  for (const [key, member] of membersBefore) {
    const counterpart = membersAfter.get(key);
    if (!counterpart) {
      problems.push(`${path}.${key}: removed`);
      continue;
    }
    if (counterpart.code === member.code) continue;
    const at = `${path}.${key}`;
    const last = isLastOverload(membersBefore, key) && isLastOverload(membersAfter, key);
    const inner =
      member.prefix !== counterpart.prefix
        ? null
        : member.type !== null && counterpart.type !== null
          ? (compareTypes(at, member.type, counterpart.type) ??
            (signatures ? compareSignatures(at, member.type, counterpart.type, "=>") : null))
          : member.method !== null && counterpart.method !== null && signatures && last
            ? compareSignatures(at, member.method, counterpart.method, ":")
            : null;
    problems.push(...(inner ?? [`${at}: changed (${member.code} → ${counterpart.code})`]));
  }
  for (const [key, member] of membersAfter) {
    if (
      !membersBefore.has(key) &&
      !member.optional &&
      !(allowRequiredKeys && member.type !== null)
    ) {
      problems.push(`${path}.${key}: added as required (${member.code}); make it optional`);
    }
  }
  return problems;
}

/**
 * Problems in the type of a property (`after`) against its published type (`before`), when
 * both are object literals, or arrays of the same form whose elements compare this way (at
 * any depth); null for any other pair, which the caller reports as a changed member.
 */
function compareTypes(path: string, before: string, after: string): string[] | null {
  if (before === after) return [];
  const objectBefore = objectLiteral(before);
  const objectAfter = objectLiteral(after);
  if (objectBefore !== null && objectAfter !== null) {
    return compareMembers(path, objectBefore, objectAfter);
  }
  const arrayBefore = arrayType(before);
  const arrayAfter = arrayType(after);
  if (arrayBefore === null || arrayAfter === null || arrayBefore.form !== arrayAfter.form) {
    return null;
  }
  return compareTypes(`${path}[]`, arrayBefore.element, arrayAfter.element);
}

/** The body of a canonical type that is an object literal, `{ … }`; null otherwise. */
function objectLiteral(type: string) {
  return type.startsWith("{") && matching(type, 0) === type.length - 1 ? type.slice(1, -1) : null;
}

/**
 * A canonical array type, `T[]`, `readonly T[]`, `Array<T>` or `ReadonlyArray<T>`: how it is
 * written (`form`) and its element type `T`, without the parentheses `(readonly T[])[]` needs;
 * null otherwise. For a type such as `A | B[]` (`[]` binds tighter than `|`, `&`, `keyof` and
 * `=>`) the element comes out as `A | B`; that is no object literal or array, so it compares
 * as written and the member is reported as changed, as before.
 */
function arrayType(type: string) {
  const generic = /^(Array|ReadonlyArray)</.exec(type)?.[1];
  // `Array<T>` is that generic only when its `>` ends the type; `Array<T>[]` is an array of it.
  if (generic && matching(type, generic.length) === type.length - 1) {
    return { form: `${generic}<T>`, element: type.slice(generic.length + 1, -1) };
  }
  const readonly = /^readonly(?![\w$]) ?/.exec(type);
  const rest = readonly ? type.slice(readonly[0].length) : type;
  if (!rest.endsWith("[]") || rest === "[]") return null;
  const element = rest.slice(0, -2);
  const grouped = element.startsWith("(") && matching(element, 0) === element.length - 1;
  return {
    form: `${readonly ? "readonly " : ""}${grouped ? "(T)" : "T"}[]`,
    element: grouped ? element.slice(1, -1) : element,
  };
}

function compareFunctions(name: string, before: Signature, after: Signature, additions = true) {
  if (before.head !== after.head || before.returns !== after.returns) {
    return [`${name}: signature changed`];
  }
  const problems = [];
  before.params.forEach((param, index) => {
    if (after.params[index] !== param) problems.push(`${name}: parameter ${index + 1} changed`);
  });
  for (const param of after.params.slice(before.params.length)) {
    if (!additions) {
      problems.push(`${name}: parameter added to an overload before the last (${param})`);
    } else if (!isOptionalParameter(param)) {
      problems.push(`${name}: required parameter added (${param})`);
    }
  }
  return problems;
}

/**
 * True for a parameter a caller may leave out: `name?: T`, or a rest parameter whose type is an
 * array type as a whole (`...name: T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`). A rest
 * parameter of any other type can require arguments, so adding it breaks: a tuple
 * (`...args: [at: number]`), or a union that only ends in an array (`[at: number] | number[]`).
 */
function isOptionalParameter(param: string) {
  if (/^[\w$]+\?:/.test(param)) return true;
  const type = /^\.\.\.[\w$]+:(.+)$/.exec(param)?.[1];
  const array = type === undefined ? null : arrayType(type);
  if (array === null) return false;
  // `Array<T>` and `(T)[]` enclose their element. A bare `T[]` is the whole type only when nothing
  // in `T` outside brackets binds looser than `[]`: no `|`, `&`, `=>`, `?` (a conditional type)
  // or space (`keyof A`, `A extends B`).
  if (!/(?:^| )T\[\]$/.test(array.form)) return true;
  return [..."|&=? "].every((char) => indexAtDepth(array.element, char) === -1);
}

/**
 * Whether the member `key` (`name`, `name#2`, …, in the order written) is the last overload of
 * its name in `map`. A parameter added to an earlier overload, even an optional one, can take
 * calls that a later overload answered: `m(a: string, b?: number): A` ahead of
 * `m(a: string, b: number): B` turns `m("x", 1)` from `B` into `A`. So only the last overload
 * may gain trailing parameters.
 */
function isLastOverload(map: ReadonlyMap<string, Member>, key: string) {
  const match = /^(.*)#(\d+)$/.exec(key);
  return !map.has(`${match ? match[1] : key}#${match ? Number(match[2]) + 1 : 2}`);
}

/**
 * Problems between two call signatures, `<…>(…): R` of a method (`returns` is `:`) or
 * `<…>(…) => R` of a function type (`=>`), compared like functions; null when either is not
 * one, which the caller reports as a changed member.
 */
function compareSignatures(path: string, before: string, after: string, returns: ":" | "=>") {
  const shapeBefore = signatureShape(before, returns);
  const shapeAfter = signatureShape(after, returns);
  return shapeBefore && shapeAfter ? compareFunctions(path, shapeBefore, shapeAfter) : null;
}

/** `<T>(a: A, b?: B): R` (or `=> R`): type parameters, parameters and return type; or null. */
function signatureShape(code: string, returns: ":" | "=>"): Signature | null {
  let open = 0;
  if (code.startsWith("<")) {
    open = matching(code, 0) + 1;
    if (open === 0) return null;
  }
  if (code[open] !== "(") return null;
  const end = matching(code, open);
  if (end === -1 || !code.startsWith(returns, end + 1)) return null;
  return {
    head: code.slice(0, open),
    params: splitAtDepth(code.slice(open + 1, end), ","),
    returns: code.slice(end + 1 + returns.length),
  };
}

/** `interface X<…> extends Y { … }` or `type X<…> = { … }`: the part before `{` and the body. */
function objectShape(code: string) {
  const open = indexAtDepth(code, "{");
  if (open === -1) return null;
  const head = code.slice(0, open);
  if (!/^(?:interface|class)\b/.test(head) && !/^type\b.*=$/.test(head)) return null;
  const end = matching(code, open);
  if (end === -1 || code.slice(end + 1).replace(/;$/, "") !== "") return null;
  return { head, body: code.slice(open + 1, end) };
}

function functionShape(code: string): Signature | null {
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
 * Members of an object type body, keyed by property or method name. `type` is the type of a
 * property (`name: type`), for comparing it by its members; null for methods and the rest.
 * `method` is the call signature of a method (`<T>(…): R`); null for properties, accessors
 * (`get`, `set`), construct signatures (`new (…)`) and the rest.
 */
function members(body: string) {
  const result = new Map<string, Member>();
  for (const code of splitAtDepth(body, ";", ",")) {
    const match =
      /^((?:readonly )?(?:get |set )?)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\w$]+)(\?)?([:(<])/.exec(
        code,
      );
    const name = match?.[2] ?? code;
    let key = name;
    let suffix = 2;
    while (result.has(key)) key = `${name}#${suffix++}`;
    const method = match !== null && match[4] !== ":" && match[1] === "" && match[2] !== "new";
    result.set(key, {
      code,
      optional: Boolean(match?.[3]),
      prefix: match ? `${match[1]}${match[3] ?? ""}` : code,
      type: match && match[4] === ":" ? code.slice(match[0].length) : null,
      method: method ? code.slice(match[0].length - 1) : null,
    });
  }
  return result;
}

/**
 * Comments removed, whitespace kept only between words, trailing separators and leading
 * union bars dropped, bundler renames (`Foo$1`) undone and union members sorted. Formatting
 * and the order of union members then cannot change it.
 */
function canonical(code: string) {
  const tokens = tokenize(stripComments(code));
  const kept: string[] = [];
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
    kept.push(/^[\w$]/.test(token) ? baseName(token) : token);
  });
  let out = "";
  let previous = "";
  for (const token of sortUnions(kept)) {
    if (/^[\w$]/.test(token) && /[\w$]$/.test(previous)) out += " ";
    out += token;
    previous = token;
  }
  return out;
}

const CLOSING: Readonly<Partial<Record<string, string>>> = {
  "{": "}",
  "(": ")",
  "[": "]",
  "<": ">",
};
/**
 * Tokens that end the type expression before them. A union never spans one: `|` binds tighter
 * than `extends`, `?`, `:`, `=>`, `in`, `as` and `is`, and looser than `&`, `keyof` or `[]`.
 */
const UNION_BOUNDARY = new Set([",", ";", ":", "=", "?", "=>", "extends", "in", "as", "is"]);

/**
 * The tokens with the members of every union in a stable order, at every depth:
 * `"b" | { k: "y" | "x" } | "a"` becomes `"a" | "b" | { k: "x" | "y" }`. A bracketed group is
 * part of the member it appears in, and is sorted inside on its own.
 */
function sortUnions(tokens: string[]) {
  let index = 0;
  /** Reads up to (not including) `close`; returns the tokens with each union sorted. */
  const sequence = (close: string | undefined): string[] => {
    const out: string[] = [];
    let operands: string[][] = [[]];
    const flush = () => {
      if (operands.length > 1) {
        operands.sort((a, b) => {
          const left = a.join(" ");
          const right = b.join(" ");
          return left < right ? -1 : left > right ? 1 : 0;
        });
      }
      operands.forEach((operand, position) => {
        if (position > 0) out.push("|");
        out.push(...operand);
      });
      operands = [[]];
    };
    while (index < tokens.length && tokens[index] !== close) {
      const token = tokens[index]!;
      index += 1;
      if (token === "|") {
        operands.push([]);
      } else if (UNION_BOUNDARY.has(token)) {
        flush();
        out.push(token);
      } else {
        const operand = operands.at(-1)!;
        operand.push(token);
        const closing = CLOSING[token];
        if (closing !== undefined) {
          operand.push(...sequence(closing));
          if (index < tokens.length) operand.push(tokens[index++]!);
        }
      }
    }
    flush();
    return out;
  };
  return sequence(undefined);
}

function tokenize(code: string) {
  const tokens = [];
  let index = 0;
  while (index < code.length) {
    const char = code.charAt(index);
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '"' || char === "'" || char === "`") {
      const end = skipString(code, index);
      tokens.push(code.slice(index, end));
      index = end;
    } else if (/[\w$]/.test(char)) {
      const match = /^[\w$]+/.exec(code.slice(index))!;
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

function stripComments(code: string) {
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

function skipComment(text: string, index: number) {
  if (text[index + 1] === "/") {
    const end = text.indexOf("\n", index);
    return end === -1 ? text.length : end + 1;
  }
  const end = text.indexOf("*/", index + 2);
  return end === -1 ? text.length : end + 2;
}

/** Index just past the string or template literal that starts at `index`. */
function skipString(text: string, index: number) {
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
function matching(text: string, open: number) {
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

function indexAtDepth(text: string, wanted: string) {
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

function splitAtDepth(text: string, ...separators: string[]) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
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
function isOpening(text: string, index: number) {
  return "{([<".includes(text[index]!);
}

function isClosing(text: string, index: number) {
  return "})]".includes(text[index]!) || (text[index] === ">" && text[index - 1] !== "=");
}

function baseName(name: string) {
  return name.replace(/\$\d+$/, "");
}

function unquote(literal: string) {
  return literal.slice(1, -1);
}
