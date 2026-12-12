import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { sharedSpecifiers } from "../../../registry/motion-delivery.ts";
import { startupHints } from "./motion-host-startup.ts";

function chunk(fileName: string, imports: string[] = []) {
  return {
    type: "chunk" as const,
    fileName,
    imports,
    code: "export {};",
    isEntry: fileName === "shell",
    facadeModuleId: fileName === "shell" ? "/src/index.html" : null,
  };
}

function fixture() {
  const entries = new Map(sharedSpecifiers.map((name) => [name, name]));
  const bundle = {
    shell: chunk("shell", ["direct"]),
    direct: chunk("direct", ["indirect"]),
    indirect: chunk("indirect"),
    common: chunk("common"),
    ...Object.fromEntries(
      sharedSpecifiers.map((name) => [
        name,
        chunk(name, ["common", "shell", "direct", "indirect"]),
      ]),
    ),
  };
  return { entries, bundle };
}

it("counts a static dependency shared by several imports once and skips the shell graph", () => {
  const { entries, bundle } = fixture();
  const hints = startupHints(bundle, entries);
  expect(hints).toHaveLength(9);
  expect(hints?.find(({ url }) => url === "/common")?.names).toEqual(
    expect.arrayContaining(["react", "react-router"]),
  );
  expect(hints?.map(({ url }) => url)).not.toContain("/indirect");
});

it("omits host hints above the request or compressed byte limit", () => {
  const { entries, bundle } = fixture();
  const overBudget = {
    ...bundle,
    react: chunk("react", ["first", "second"]),
    first: chunk("first"),
    second: chunk("second"),
  };
  expect(startupHints(overBudget, entries)).toBeUndefined();
  bundle.common.code = randomBytes(40_000).toString("base64");
  expect(startupHints(bundle, entries)).toBeUndefined();
});
