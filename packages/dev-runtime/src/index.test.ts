import { describe, expect, it } from "vitest";
import { validateDevRuntimeOptions } from "./index.ts";

describe("validateDevRuntimeOptions", () => {
  it("accepts a product with a local app and no service URL", () => {
    expect(
      validateDevRuntimeOptions({ product: "motion", appUrl: "http://localhost:5173" }),
    ).toEqual([]);
  });

  it("reports every invalid field", () => {
    expect(
      validateDevRuntimeOptions({ product: "Motion", appUrl: "nope", serviceUrl: "also nope" }),
    ).toHaveLength(3);
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<h1>x</h1>",
    "ftp://localhost:5173",
    "ws://localhost:5173",
    "blob:http://localhost:5173/x",
  ])("refuses %s as appUrl or serviceUrl: http: and https: only", (url) => {
    expect(validateDevRuntimeOptions({ product: "motion", appUrl: url })).toEqual([
      `invalid appUrl: ${url} (http: or https: only)`,
    ]);
    expect(
      validateDevRuntimeOptions({ product: "motion", appUrl: "https://x.dev", serviceUrl: url }),
    ).toEqual([`invalid serviceUrl: ${url} (http: or https: only)`]);
  });

  it("accepts http: and https: URLs", () => {
    expect(
      validateDevRuntimeOptions({
        product: "motion",
        appUrl: "https://motion.dev.example:8443/app",
        serviceUrl: "http://127.0.0.1:3000",
      }),
    ).toEqual([]);
  });
});
