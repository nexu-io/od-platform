import init, { transform, type Rule, type Selector } from "lightningcss-wasm";

await init();

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const placeholderRule = encoder.encode(".selector { color: red }");
const documentRules = new Set<Rule["type"]>([
  "import",
  "font-face",
  "font-feature-values",
  "font-palette-values",
  "view-transition",
  "counter-style",
  "namespace",
  "page",
  "viewport",
  "position-try",
]);

interface Scope {
  parentAnchored: boolean;
  inScope: boolean;
}

const unscoped: Scope = { parentAnchored: false, inScope: false };

export function findGlobalSelectors(css: string): string[] {
  return scanCss(css).findings;
}

export function isGlobalSelector(selector: string): boolean {
  let global = false;
  transform({
    filename: "selector.css",
    code: encoder.encode(`${selector} { color: red }`),
    errorRecovery: true,
    visitor: {
      Rule: {
        style({ value }) {
          global ||= value.selectors.some((part) =>
            isGlobal(part, { ...unscoped, parentAnchored: true }),
          );
        },
      },
    },
  });
  return global;
}

interface CssScan {
  findings: string[];
  warnings: string[];
  allowedProperties: string[];
}

export function scanCss(css: string, product?: string): CssScan {
  const findings: (() => string)[] = [];
  const allowedProperties: string[] = [];
  const scopes = [unscoped];
  const { warnings } = transform({
    filename: "stylesheet.css",
    code: encoder.encode(css),
    errorRecovery: true,
    visitor: {
      Rule(rule) {
        const parent = scopes.at(-1) ?? unscoped;
        let scope = parent;
        if (rule.type === "style") {
          const globals = rule.value.selectors.filter((selector) => isGlobal(selector, parent));
          for (const selector of globals) findings.push(() => printSelectors([selector]));
          scope = { ...parent, parentAnchored: globals.length === 0 };
        } else if (rule.type === "scope") {
          const roots = rule.value.scopeStart;
          const inScope = roots?.length
            ? roots.every((root) => !isGlobal(root, parent))
            : parent.inScope || parent.parentAnchored;
          if (!inScope) {
            findings.push(() => (roots?.length ? `@scope (${printSelectors(roots)})` : "@scope"));
          }
          scope = { ...parent, inScope };
        } else if (rule.type === "property") {
          const { name, inherits } = rule.value;
          const prefix = `--${product}-`;
          if (
            product &&
            name.startsWith(prefix) &&
            name.length > prefix.length &&
            !inherits &&
            !name.startsWith("--od-")
          ) {
            allowedProperties.push(name);
          } else {
            findings.push(() => `@property ${name}`);
          }
        } else {
          for (const name of globalAtRules(rule, product)) findings.push(() => name);
        }
        scopes.push(scope);
      },
      RuleExit() {
        scopes.pop();
      },
    },
  });
  return {
    findings: findings.map((print) => print()),
    warnings: warnings.map(({ message, loc }) => `line ${loc.line}:${loc.column}: ${message}`),
    allowedProperties,
  };
}

function globalAtRules(rule: Rule, product?: string): string[] {
  if (rule.type === "keyframes") {
    const name = rule.value.name.value;
    const prefix = `${product}-`;
    if (
      product &&
      name.startsWith(prefix) &&
      name.length > prefix.length &&
      !name.startsWith("od-")
    ) {
      return [];
    }
    return [`@keyframes ${name}`];
  }
  if (rule.type === "layer-statement" || rule.type === "layer-block") {
    const layers = rule.type === "layer-statement" ? rule.value.names : [rule.value.name ?? []];
    return layers.filter(([first]) => first === "od").map((layer) => `@layer ${layer.join(".")}`);
  }
  return documentRules.has(rule.type) ? [`@${rule.type}`] : [];
}

function isGlobal(selector: Selector, scope: Scope): boolean {
  return touchesDocumentRoot(selector) || (!scope.inScope && !hasAnchor(selector, scope));
}

function touchesDocumentRoot(selector: Selector): boolean {
  return selector.some((component) => {
    if (component.type === "type") return ["html", "body"].includes(component.name.toLowerCase());
    if (component.type !== "pseudo-class") return false;
    if (component.kind === "root") return true;
    if (component.kind === "not") return false;
    if ("selectors" in component && Array.isArray(component.selectors?.[0])) {
      return (component.selectors as Selector[]).some(touchesDocumentRoot);
    }
    if (component.kind === "nth-child" || component.kind === "nth-last-child") {
      return component.of?.some(touchesDocumentRoot) ?? false;
    }
    return false;
  });
}

function hasAnchor(selector: Selector, scope: Scope): boolean {
  return selector.some((component) => {
    switch (component.type) {
      case "id":
      case "class":
      case "attribute":
        return true;
      case "nesting":
        return scope.parentAnchored;
      case "pseudo-class":
        switch (component.kind) {
          case "host":
            return true;
          case "is":
          case "where":
          case "any":
            return component.selectors.every((branch) => hasAnchor(branch, scope));
          case "nth-child":
          case "nth-last-child":
            return component.of?.every((branch) => hasAnchor(branch, scope)) ?? false;
          default:
            return false;
        }
      default:
        return false;
    }
  });
}

function printSelectors(selectors: Selector[]): string {
  const canonical = selectors.map((selector): Selector =>
    selector.map((component) => {
      if (component.type !== "pseudo-element") return component;
      if (["before", "after", "first-letter", "first-line"].includes(component.kind)) {
        return { type: "pseudo-element", kind: "custom", name: component.kind };
      }
      return component;
    }),
  );
  const output = decoder.decode(
    transform({
      filename: "selector.css",
      code: placeholderRule,
      visitor: { Selector: () => canonical },
    }).code,
  );
  return output.slice(0, output.lastIndexOf("{")).trimEnd();
}
