#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isProductName, RESERVED_PRODUCT_NAMES } from "@opendesignai/contracts";
import contracts from "@opendesignai/contracts/package.json" with { type: "json" };

try {
  const [name, ...rest] = process.argv.slice(2);
  if (!name || rest.length || !isProductName(name) || RESERVED_PRODUCT_NAMES.has(name))
    throw new Error("Usage: npm create @opendesignai/app <product-name>");
  const root = resolve(name);
  mkdirSync(root);
  mkdirSync(join(root, "src"));
  const write = (file: string, content: string) =>
    writeFileSync(join(root, file), content, { flag: "wx" });
  const json = (file: string, content: unknown) =>
    write(file, JSON.stringify(content, null, 2) + "\n");
  json("package.json", {
    name,
    version: "0.1.0",
    type: "module",
    license: "Apache-2.0",
    files: ["dist", "open-design.json"],
    exports: { "./App": "./dist/app.js", "./open-design.json": "./open-design.json" },
    scripts: {
      dev: "vite --host 127.0.0.1",
      build: "vite build",
      check: "npm run build && od-app check --manifest open-design.json --tier L2",
    },
    dependencies: {
      "@opendesignai/contracts": contracts.version,
      "@opendesignai/shell-sdk": "0.1.0-alpha.2",
    },
    devDependencies: { "@opendesignai/dev-runtime": "0.1.0-alpha.0", vite: "8.4.1" },
  });
  json("open-design.json", {
    specVersion: "1",
    name,
    title: name,
    version: "0.1.0",
    od: {
      kind: "product",
      capabilities: [
        "session@1",
        "i18n@1",
        "chrome@1",
        "tracking@1",
        "billing@1",
        "storage@1",
        "projects@1",
      ],
      app: { mount: { expose: "./App", version: "1" }, nav: [{ path: "/", label: name }] },
    },
  });
  write(
    "vite.config.js",
    `import { defineConfig } from "vite";
import { odDevShell } from "@opendesignai/dev-runtime/vite";

export default defineConfig({
  plugins: [odDevShell({ entry: "/src/app.js", home: "/${name}" })],
  build: {
    target: "es2024",
    lib: { entry: { app: "src/app.js" }, formats: ["es"] },
    rolldownOptions: { external: ["@opendesignai/contracts", "@opendesignai/shell-sdk"] },
  },
});
`,
  );
  write(
    "src/app.js",
    `import { connectShell } from "@opendesignai/shell-sdk";

export async function mount(element, context) {
  const sdk = await connectShell(context.bridge);
  const heading = document.createElement("h1");
  heading.textContent = "${name}";
  const summary = document.createElement("p");
  const [account, billing] = await Promise.all([sdk.session.getAccount(), sdk.billing.getSummary()]);
  if (account.ok && account.data.state === "signed-in") summary.textContent = account.data.user.name;
  if (billing.ok && billing.data.plan) summary.textContent += " · " + billing.data.plan;
  element.append(heading, summary);
  await sdk.chrome.setTitle({ title: heading.textContent });
  return { unmount: () => element.replaceChildren() };
}
`,
  );
  write(".gitignore", "node_modules/\ndist/\n");
  write(
    "README.md",
    `# ${name}

Install dependencies, run npm run dev, then npm run check. For pre-release testing,
install the matching packed platform packages instead of unpublished npm versions.
See od-platform docs/app-onboarding.md for reviewed registration and local Compose.
`,
  );
  console.log(`Created ${name}. Run cd ${name}, npm install, npm run dev, npm run check.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not create app");
  process.exitCode = 1;
}
