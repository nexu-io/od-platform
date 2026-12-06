// @vitest-environment happy-dom
import { matchRoutes } from "react-router";
import { describe, expect, it } from "vitest";
import type { ShellProduct } from "../products/catalog.ts";
import type { Shell } from "../shell.ts";
import { createShellRouter } from "./routes.tsx";

const products = [
  { name: "alpha", basePath: "/alpha" },
  { name: "beta", basePath: "/beta" },
] as ShellProduct[];

describe("createShellRouter", () => {
  // `ExactProductRoute` refuses `/ALPHA/editor` as well, so no browser test notices when
  // `caseSensitive` goes; the B2 decision keeps both.
  it("makes every product route case-sensitive", () => {
    const router = createShellRouter({ products } as unknown as Shell);
    try {
      const children = router.routes[0]?.children ?? [];
      expect(children.map(({ path, caseSensitive }) => ({ path, caseSensitive }))).toEqual([
        { path: undefined, caseSensitive: undefined },
        { path: "/settings/:section?", caseSensitive: undefined },
        { path: "/alpha/*", caseSensitive: true },
        { path: "/beta/*", caseSensitive: true },
        { path: "*", caseSensitive: undefined },
      ]);
      const last = (pathname: string) => matchRoutes(router.routes, pathname)?.at(-1)?.route.path;
      expect(last("/settings/models")).toBe("/settings/:section?");
      expect(last("/alpha/editor")).toBe("/alpha/*");
      expect(last("/ALPHA/editor")).toBe("*");
      expect(last("/Beta")).toBe("*");
    } finally {
      router.dispose();
    }
  });
});
