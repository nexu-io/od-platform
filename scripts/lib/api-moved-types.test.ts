import { expect, it } from "vitest";
import { apiOf, compareApis } from "./api-diff.ts";
import { resolveMovedTypes } from "./api-moved-types.ts";

const baseApi = apiOf(
  "type Media = { src: string }; export interface Placement { media: Media[]; }",
);
const currentApi = apiOf('export { Placement } from "@example/contracts";');
const check = (target: string) =>
  compareApis(
    baseApi,
    resolveMovedTypes(baseApi, currentApi, new Map([["@example/contracts", apiOf(target)]])),
    "@example/sdk",
  );

it("accepts the same public type and its private dependencies moving to another checked entry", () => {
  expect(
    check("export type Media = { src: string }; export interface Placement { media: Media[]; }")
      .breaking,
  ).toEqual([]);
});

it("rejects a removed or changed relocated dependency", () => {
  expect(check("export interface Placement { media: Media[]; }").breaking).toContain(
    "(local) Media: removed",
  );
  expect(
    check("export type Media = { src: number }; export interface Placement { media: Media[]; }")
      .breaking,
  ).not.toEqual([]);
});

it("rejects an unknown re-export or a changed shape", () => {
  expect(
    check(
      "export type Media = { src: string }; export interface Placement { media: Media[]; title: string; }",
    ).breaking,
  ).not.toEqual([]);
  expect(
    compareApis(baseApi, resolveMovedTypes(baseApi, currentApi, new Map()), "@example/sdk")
      .breaking,
  ).not.toEqual([]);
});

function relocation(before: string, after: string, target: string) {
  const base = apiOf(before);
  return compareApis(
    base,
    resolveMovedTypes(base, apiOf(after), new Map([["@example/contracts", apiOf(target)]])),
    "@example/sdk",
  ).breaking;
}

it("rejects changes to exported dependencies in the target", () => {
  const before =
    "export type Media = { src: string }; export interface Placement { media: Media[]; }";
  expect(
    relocation(
      before,
      'export type Media = { src: string }; export { Placement } from "@example/contracts";',
      "export type Media = { src: number }; export interface Placement { media: Media[]; }",
    ),
  ).not.toEqual([]);
});

it("rejects global symbol shadowing by target declarations or imports", () => {
  const shape = "export interface Placement { copy: Record<string, string>; }";
  const after = 'export { Placement } from "@example/contracts";';
  expect(relocation(shape, after, shape)).toEqual([]);
  expect(relocation(shape, after, `type Record<K, V> = number; ${shape}`)).not.toEqual([]);
  expect(relocation(shape, after, `import { Record } from "other"; ${shape}`)).not.toEqual([]);
});

it("rejects synthesizing a removed local referenced by a non-moved declaration", () => {
  const type = "type Media = {src: string};";
  const placement = "export interface Placement { media: Media[]; }";
  const remaining = "export interface Other { media: Media; }";
  expect(
    relocation(
      `${type} ${placement} ${remaining}`,
      `import { Media } from "other"; export { Placement } from "@example/contracts"; ${remaining}`,
      `${type} ${placement}`,
    ),
  ).not.toEqual([]);
});

it("rejects imported or unresolved dependencies rather than guessing their identity", () => {
  const shape = "export interface Placement { copy: Imported; }";
  expect(
    relocation(
      `import { Imported } from "first"; ${shape}`,
      'export { Placement } from "@example/contracts";',
      `import { Imported } from "second"; ${shape}`,
    ),
  ).not.toEqual([]);
});

it("rejects removing a transitive helper still used by an exported dependency", () => {
  const helper = "type Source = { path: string };";
  const media = "export type Media = { src: Source };";
  const placement = "export interface Placement { media: Media; }";
  expect(
    relocation(
      `${helper} ${media} ${placement}`,
      `import { Source } from "other"; ${media} export { Placement } from "@example/contracts";`,
      `${helper} ${media} ${placement}`,
    ),
  ).not.toEqual([]);
});

it("requires equal numbers of identical merged declarations", () => {
  const original = "interface Placement { a: string; } export interface Placement { a: string; }";
  expect(
    relocation(
      original,
      'export { Placement } from "@example/contracts";',
      "export interface Placement { a: string; } export interface Placement { b: number; }",
    ),
  ).not.toEqual([]);
});
