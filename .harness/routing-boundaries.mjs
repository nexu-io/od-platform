import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const devAdapters = {
  "packages/dev-runtime/src/gateway.ts": [
    "apps/gateway/src/app.ts",
    "apps/gateway/src/registry.ts",
  ],
  "packages/dev-runtime/src/vite.ts": ["apps/gateway/src/shell.ts"],
};

const sdkRegistryModules = new Set(["registry/campaign-types.ts", "registry/release.ts"]);
const nodeOnlyRegistryModules = new Set([
  "registry/feature-evaluation",
  "registry/feature-scope",
  "registry/feature-tree",
]);

function repoPath(root, path) {
  return relative(root, path).split(sep).join("/");
}

function targetPath(root, from, specifier) {
  const spec = specifier.split("?")[0];
  if (spec.startsWith(".")) return repoPath(root, resolve(root, dirname(from), spec));
  if (isAbsolute(spec)) return repoPath(root, spec);
  for (const app of ["shell", "gateway"]) {
    const packageName = `@opendesignai/${app}`;
    if (spec === packageName || spec.startsWith(`${packageName}/`))
      return join("apps", app, spec.slice(packageName.length)).split(sep).join("/");
  }
}

function inside(path, dir) {
  return path === dir || path.startsWith(`${dir}/`);
}

function forbidden(from, to) {
  const shell = "apps/shell";
  const gateway = "apps/gateway";
  if (inside(from, shell))
    return (
      inside(to, gateway) || nodeOnlyRegistryModules.has(to.replace(/\.(?:[cm]?ts|[cm]?js)$/u, ""))
    );
  if (inside(from, gateway)) return inside(to, shell);
  if (inside(from, "registry")) return inside(to, "apps");
  if (inside(from, "packages/shell-sdk")) return inside(to, "apps");
  if (inside(from, "packages/contracts")) return inside(to, "apps") || inside(to, "registry");
  if (inside(from, "packages/dev-runtime") && inside(to, gateway)) {
    return !devAdapters[from]?.includes(to);
  }
  return false;
}

const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      crossLayer:
        "{{from}} must not depend on {{to}}. Use the registered shared inputs and dependency directions.",
      sdkRegistry:
        "{{from}} must not depend on {{to}}. SDK registry inputs must be reviewed pure modules.",
    },
  },
  create(context) {
    const root = realpathSync(context.cwd);
    const from = repoPath(root, realpathSync(resolve(context.cwd, context.filename)));
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(from)) return {};

    function check(node, source) {
      const specifier =
        source?.type === "TemplateLiteral" && source.expressions.length === 0
          ? source.quasis[0]?.value.cooked
          : source?.value;
      if (typeof specifier !== "string") return;
      const to = targetPath(root, from, specifier);
      if (!to) return;
      if (
        inside(from, "packages/shell-sdk") &&
        inside(to, "registry") &&
        !sdkRegistryModules.has(to)
      ) {
        context.report({ node, messageId: "sdkRegistry", data: { from, to } });
      } else if (forbidden(from, to))
        context.report({ node, messageId: "crossLayer", data: { from, to } });
    }

    function declaration(node) {
      check(node, node.source);
    }

    return {
      ImportDeclaration: declaration,
      ExportNamedDeclaration: declaration,
      ExportAllDeclaration: declaration,
      ImportExpression: declaration,
      TSImportType(node) {
        check(node, node.source ?? node.argument);
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require")
          check(node, node.arguments[0]);
      },
    };
  },
};

export default { rules: { "routing-boundaries": rule } };
