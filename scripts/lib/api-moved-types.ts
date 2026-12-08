import { apiText, splitStatements, type Api } from "./api-diff.ts";

const reexport = /^re-export ([\w$]+) from "([^"]+)"$/u;
const globalTypes = new Set(["Record"]);
const primitives = new Set([
  "string",
  "number",
  "boolean",
  "null",
  "undefined",
  "unknown",
  "never",
  "true",
  "false",
]);
const identifier = /^[A-Za-z_$][\w$]*$/u;
const tokensPattern =
  /\s+|[A-Za-z_$][\w$]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{}[\]:?;,|<>=&()]/gu;

function identical(before: string[] | undefined, after: string[]) {
  if (before?.length !== after.length) return false;
  const sorted = after.toSorted();
  return before.toSorted().every((code, index) => code === sorted[index]);
}

function words(code: string): readonly string[] {
  return code.match(/[A-Za-z_$][\w$]*/gu) ?? [];
}

function sourceBindings(api: Api) {
  const text = apiText(api);
  if (text === undefined) return;
  const imports = new Set<string>();
  const declarations = new Set<string>();
  for (const statement of splitStatements(text)) {
    if (statement.kind === "import") for (const name of words(statement.code)) imports.add(name);
    else if (statement.kind === "declaration" && statement.name) {
      if (/^(?:namespace|module) /u.test(statement.code)) return;
      declarations.add(statement.name);
    } else if (statement.kind === "other") return;
  }
  return { imports, declarations };
}

function typeReferences(declarations: readonly string[]) {
  const names = new Set<string>();
  for (const declaration of declarations) {
    const chunks = declaration.match(tokensPattern) ?? [];
    if (chunks.join("") !== declaration) return;
    const tokens = chunks.filter((token) => token.trim() !== "");
    let at = 0;
    const peek = () => tokens[at];
    const take = (token: string) => {
      if (peek() !== token) return false;
      at += 1;
      return true;
    };
    const word = () => {
      const token = peek();
      if (token === undefined || !identifier.test(token)) return;
      at += 1;
      return token;
    };
    function literal() {
      const token = peek();
      if (!token || !/^["']/u.test(token)) return false;
      at += 1;
      return true;
    }
    function object(): boolean {
      if (!take("{")) return false;
      while (!take("}")) {
        if (!word() && !literal()) return false;
        take("?");
        if (!take(":") || !type()) return false;
        if (!take(";") && !take(",") && peek() !== "}") return false;
      }
      return true;
    }
    function primary(): boolean {
      if (peek() === "{") return object();
      if (take("(")) return type() && take(")");
      if (literal()) return true;
      const name = word();
      if (!name) return false;
      if (!primitives.has(name)) names.add(name);
      if (take("<")) {
        if (!type()) return false;
        while (take(",")) if (!type()) return false;
        if (!take(">")) return false;
      }
      return true;
    }
    function item(): boolean {
      if (!primary()) return false;
      while (take("[")) if (!take("]")) return false;
      return true;
    }
    function type(): boolean {
      if (!item()) return false;
      while (take("|") || take("&")) if (!item()) return false;
      return true;
    }
    if (take("interface")) {
      if (!word() || !object()) return;
    } else if (take("type")) {
      if (!word() || !take("=") || !type()) return;
    } else return;
    take(";");
    if (at !== tokens.length) return;
  }
  return names;
}

function lookupDeclaration(api: Api, name: string) {
  return api.get(name) ?? api.get(`(local) ${name}`);
}

function dependencyProof(base: Api, target: Api, root: string, moved: string[]) {
  const baseBindings = sourceBindings(base);
  const targetBindings = sourceBindings(target);
  if (!baseBindings || !targetBindings) return;
  const pending = [moved];
  const dependencies: Api = new Map();
  const seen = new Set([root]);
  for (const codes of pending) {
    const references = typeReferences(codes);
    if (!references) return;
    for (const name of references) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (baseBindings.imports.has(name) || targetBindings.imports.has(name)) return;
      const before = lookupDeclaration(base, name);
      const after = lookupDeclaration(target, name);
      if (!before) {
        if (
          !globalTypes.has(name) ||
          after ||
          baseBindings.declarations.has(name) ||
          targetBindings.declarations.has(name)
        )
          return;
        continue;
      }
      if (
        !after ||
        !baseBindings.declarations.has(name) ||
        !targetBindings.declarations.has(name) ||
        !identical(before, after)
      )
        return;
      const key = base.has(name) ? name : `(local) ${name}`;
      dependencies.set(key, after);
      pending.push(after);
    }
  }
  return dependencies;
}

function hasOtherReference(
  base: Api,
  root: string,
  removedLocals: ReadonlySet<string>,
  local: string,
) {
  const name = local.slice("(local) ".length);
  return [...base].some(
    ([key, codes]) =>
      key !== root && !removedLocals.has(key) && codes.some((code) => words(code).includes(name)),
  );
}

export function resolveMovedTypes(base: Api, current: Api, entries: ReadonlyMap<string, Api>): Api {
  const resolved = new Map(current);
  for (const [name, declarations] of base) {
    const alias = current.get(name);
    if (alias?.length !== 1) continue;
    const match = reexport.exec(alias[0]!);
    if (!match || match[1] !== name) continue;
    const target = entries.get(match[2]!);
    const moved = target?.get(name);
    if (!target || !moved || !identical(declarations, moved)) continue;
    const dependencies = dependencyProof(base, target, name, moved);
    if (!dependencies) continue;
    const removedLocals = [...dependencies].filter(
      ([key]) => key.startsWith("(local) ") && !current.has(key),
    );
    const removedKeys = new Set(removedLocals.map(([key]) => key));
    if (removedLocals.some(([key]) => hasOtherReference(base, name, removedKeys, key))) continue;
    resolved.set(name, moved);
    for (const [key, dependency] of removedLocals) resolved.set(key, dependency);
  }
  return resolved;
}
