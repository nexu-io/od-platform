import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const devAdapters = {
  "packages/dev-runtime/src/gateway.ts": [
    "apps/gateway/src/app.ts",
    "apps/gateway/src/registry.ts",
  ],
  "packages/dev-runtime/src/vite.ts": ["apps/gateway/src/shell.ts"],
};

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
  if (inside(from, shell)) return inside(to, gateway);
  if (inside(from, gateway)) return inside(to, shell);
  if (inside(from, "registry")) return inside(to, "apps");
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
        "{{from}} must not depend on {{to}}. Move shared input to registry or reuse a registered dev-runtime adapter.",
    },
  },
  create(context) {
    const root = realpathSync(context.cwd);
    const from = repoPath(root, realpathSync(resolve(context.cwd, context.filename)));
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(from)) return {};

    function check(node, source) {
      if (typeof source?.value !== "string") return;
      const to = targetPath(root, from, source.value);
      if (to && forbidden(from, to))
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
