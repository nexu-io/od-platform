import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import table from "../../../../registry/redirects.json" with { type: "json" };
import {
  RedirectTableError,
  compileRedirects,
  matchRedirect,
  type RedirectRule,
  type RedirectTable,
} from "./redirects.ts";

const sections = (table as RedirectTable).sections.filter(({ unlessEnabled }) => !unlessEnabled);
const rules = compileRedirects({ sections });

const at = (compiled: typeof rules, pathname: string) =>
  matchRedirect(compiled, { pathname, search: "", hash: "" })?.to;

const bad = (rule: RedirectRule) =>
  compileRedirects({ sections: [{ product: "motion", rules: [rule] }] });

/**
 * Whether some path matches both patterns: static segments compare without case (as the
 * matcher does), a `:param` matches any one segment and a final `*` the rest, none included.
 */
function overlaps(a: string, b: string): boolean {
  const left = a.split("/").filter(Boolean);
  const right = b.split("/").filter(Boolean);
  for (let index = 0; ; index += 1) {
    const x = left[index];
    const y = right[index];
    if (x === "*" || y === "*") return true;
    if (x === undefined || y === undefined) return x === y;
    if (!x.startsWith(":") && !y.startsWith(":") && x.toLowerCase() !== y.toLowerCase()) {
      return false;
    }
  }
}

/** Rules whose target another rule (or the rule itself) would redirect again. */
function loopsAndChains(compiled: typeof rules): string[] {
  return compiled.flatMap(({ rule }) =>
    compiled
      .filter((other) => overlaps(rule.to, other.rule.from))
      .map((other) => `${rule.from} → ${rule.to} → (${other.rule.from}) ${other.rule.to}`),
  );
}

/** The backticked paths in a table cell. */
const paths = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

function redirect(url: string) {
  const { pathname, search, hash } = new URL(url, "https://od.test");
  return matchRedirect(rules, { pathname, search, hash });
}

/**
 * Every current URL of docs/motion-migration.md §2, with an example value for each parameter,
 * and where it must lead. The last test checks this list against the document itself.
 */
const MIGRATION: [route: string, from: string, to: string][] = [
  ["editor", "/editor", "/motion/editor"],
  ["editor", "/editor/p_1", "/motion/editor/p_1"],
  ["studio", "/create/text-to-video", "/motion/create/text-to-video"],
  ["studio", "/cinema/noir", "/motion/cinema/noir"],
  ["studio", "/sound", "/motion/sound"],
  ["studio", "/sound/sfx", "/motion/sound/sfx"],
  ["studio", "/audio", "/motion/audio"],
  ["studio", "/audio/voice", "/motion/audio/voice"],
  ["studio", "/studios/shorts/hook", "/motion/studios/shorts/hook"],
  ["cinema", "/cinema", "/motion/cinema"],
  ["scenarios", "/scenarios", "/motion/scenarios"],
  ["scenario", "/scenarios/launch", "/motion/scenarios/launch"],
  ["skills", "/studios/shorts", "/motion/studios/shorts"],
  ["skills", "/skills", "/motion/skills"],
  ["skills", "/skills/s_9", "/motion/skills/s_9"],
  ["brand-kit", "/brand-kit", "/motion/brand-kit"],
  ["brand-kit", "/brand-kit/mine", "/motion/brand-kit/mine"],
  ["templates", "/templates", "/motion/templates"],
  ["explore", "/explore", "/motion/explore"],
  ["explore", "/explore/creators", "/motion/explore/creators"],
  ["assets", "/assets", "/motion/assets"],
  ["assets", "/assets/a_1", "/motion/assets/a_1"],
  ["model-hub", "/model-hub", "/motion/model-hub"],
  ["model-hub", "/model-hub/flux", "/motion/model-hub/flux"],
  ["model-hub", "/models/hub/flux", "/motion/models/hub/flux"],
  ["model-overview", "/models/openai%2Fgpt-image", "/motion/models/openai%2Fgpt-image"],
  ["model-overview", "/models/openai/gpt-image/pricing", "/motion/models/openai/gpt-image/pricing"],
  ["design", "/design", "/motion/design"],
  ["design", "/design/projects/d_1", "/motion/design/projects/d_1"],
  ["design", "/design/poster", "/motion/design/poster"],
  ["agent", "/agent", "/motion/agent"],
  ["agent", "/super-agent", "/motion/super-agent"],
  ["mcp", "/mcp-setup", "/motion/mcp-setup"],
  ["mcp", "/mcp-setup/claude", "/motion/mcp-setup/claude"],
  ["game", "/studios/game", "/game"],
];

describe("the redirect table (registry/redirects.json)", () => {
  it.each(MIGRATION)("%s: %s → %s", (_route, from, to) => {
    expect(redirect(from)?.to).toBe(to);
    // The query string and the hash survive every rule.
    expect(redirect(`${from}?session=s_1&tab=a#project/p_1?t=3`)?.to).toBe(
      `${to}?session=s_1&tab=a#project/p_1?t=3`,
    );
    expect(redirect(`${from}/`)?.to).toBe(to);
  });

  it("uses every rule when both Motion and Game are enabled", () => {
    const used = new Set([
      ...MIGRATION.map(([, from]) => redirect(from)?.rule),
      redirect("/?a")?.rule,
    ]);
    expect(rules.map(({ rule }) => rule.from).filter((from) => !used.has(from))).toEqual([]);
  });

  it("sends old links on / to /motion/ as they are, and leaves a bare / alone", () => {
    expect(redirect("/?page=skills")).toEqual({
      to: "/motion/?page=skills",
      product: "motion",
      rule: "/",
    });
    expect(redirect("/?project=p_1#project/p_1")?.to).toBe("/motion/?project=p_1#project/p_1");
    expect(redirect("/#project/p_1")?.to).toBe("/motion/#project/p_1");
    expect(redirect("/?session=s_1")?.to).toBe("/motion/?session=s_1");
    expect(redirect("/?embed=1&hostChrome=1#project/p_1")?.to).toBe(
      "/motion/?embed=1&hostChrome=1#project/p_1",
    );
    expect(redirect("/")).toBeNull();
    expect(redirect("/?")).toBeNull();
  });

  it("matches /studios/game before /studios/:studioId, whatever the order of the file", () => {
    const reversed = compileRedirects({
      sections: sections.toReversed().map((section) => ({
        ...section,
        rules: section.rules.toReversed(),
      })),
    });
    for (const compiled of [rules, reversed]) {
      expect(at(compiled, "/studios/game")).toBe("/game");
      expect(at(compiled, "/studios/shorts")).toBe("/motion/studios/shorts");
      expect(at(compiled, "/studios/game/hook")).toBe("/game/hook");
      expect(at(compiled, "/studios/game/arcade/level")).toBe("/game/arcade/level");
    }
  });

  it.each([
    "/motion",
    "/motion/explore",
    "/game",
    "/settings",
    "/settings/mcp",
    "/404",
    "/nowhere",
  ])("leaves %s alone", (url) => {
    expect(redirect(url)).toBeNull();
  });

  // A redirect always lands on a URL no rule matches: no rule leads to itself (an "unchanged"
  // row of the migration table copied into the file) or into another rule's old URL.
  it.each(rules.map(({ rule }) => [rule.from, rule.to] as const))(
    "%s → %s: the target is redirected no further",
    (from, to) => {
      expect(
        rules.filter(({ rule }) => overlaps(to, rule.from)).map(({ rule }) => rule.from),
      ).toEqual([]);
      const example = from.replaceAll(/:[A-Za-z_]\w*/g, "x1").replace(/\*$/, "a/b");
      const first = redirect(`${example}?q=1#h`);
      expect(first?.rule).toBe(from);
      expect(redirect(first?.to ?? "")).toBeNull();
    },
  );

  it("finds loops and chains in a table that has them", () => {
    const looping = compileRedirects({
      sections: [
        {
          product: "motion",
          rules: [
            { from: "/editor", to: "/motion/editor" },
            { from: "/motion/editor", to: "/motion/editor" },
            { from: "/old/:id", to: "/motion/models/:id" },
            { from: "/motion/models/*", to: "/motion/model-hub" },
          ],
        },
      ],
    });
    expect(loopsAndChains(looping)).toEqual([
      "/editor → /motion/editor → (/motion/editor) /motion/editor",
      "/motion/editor → /motion/editor → (/motion/editor) /motion/editor",
      "/old/:id → /motion/models/:id → (/motion/models/*) /motion/model-hub",
    ]);
    expect(loopsAndChains(rules)).toEqual([]);
  });

  it("does not stretch a rule over extra segments", () => {
    expect(redirect("/editor/p_1/extra")).toBeNull();
  });

  // Raw pathnames, as `location.pathname` has them on the shell's origin: a browser turns
  // `https://od.test/\\evil.example` into `//evil.example`.
  it.each([
    "//evil.example",
    "//evil.example/editor",
    "/editor//evil.example",
    "/models//evil.example",
    "/models/x//evil.example",
    "/%2F%2Fevil.example",
    "/\\evil.example",
    "/editor/\\evil.example/x",
  ])("never leads outside the app: %s", (pathname) => {
    expect(matchRedirect(rules, { pathname, search: "?a=1", hash: "#b" })).toBeNull();
  });

  it("checks only the path it builds: a query or hash with a backslash still redirects", () => {
    // URLs keep a backslash as it is in the query and the hash, where it cannot change the path.
    expect(redirect("/editor/p_1?next=a\\b#project/\\x")?.to).toBe(
      "/motion/editor/p_1?next=a\\b#project/\\x",
    );
    expect(redirect("/#project/p_1\\t")?.to).toBe("/motion/#project/p_1\\t");
    // Only a real query string and hash are kept: nothing can be appended to the path.
    expect(
      matchRedirect(rules, { pathname: "/editor", search: "x//evil.example", hash: "y" })?.to,
    ).toBe("/motion/editor");
  });

  it("keeps encoded slashes and query values inside the target, under /motion", () => {
    expect(redirect("/editor/%2F%2Fevil.example")?.to).toBe("/motion/editor/%2F%2Fevil.example");
    expect(redirect("/editor?next=//evil.example")?.to).toBe("/motion/editor?next=//evil.example");
  });

  it("refuses malformed rules", () => {
    expect(() => bad({ from: "/a/:id", to: "/motion/:other" })).toThrow(RedirectTableError);
    expect(() => bad({ from: "/a", to: "/motion/*" })).toThrow(RedirectTableError);
    expect(() => bad({ from: "/a", to: "//evil.example" })).toThrow(RedirectTableError);
    expect(() => bad({ from: "/a", to: "/game" })).toThrow(/must lead into \/motion/);
    expect(() => bad({ from: "a", to: "/motion" })).toThrow(RedirectTableError);
    expect(() => bad({ from: "/a/*/b", to: "/motion" })).toThrow(RedirectTableError);
  });

  it("covers every row of the URL table in docs/motion-migration.md", () => {
    const doc = readFileSync(
      new URL("../../../../docs/motion-migration.md", import.meta.url),
      "utf8",
    );
    const rows = doc
      .split("\n")
      .filter((line) => /^\| [a-z-]+ +\| `/.test(line))
      .map((line) => {
        const [, id = "", current = "", next = ""] = line.split("|").map((cell) => cell.trim());
        return { id, olds: paths(current), news: paths(next) };
      });
    expect(rows.map((row) => row.id)).toEqual([
      "motion",
      "editor",
      "studio",
      "cinema",
      "scenarios",
      "scenario",
      "skills",
      "brand-kit",
      "templates",
      "explore",
      "assets",
      "model-hub",
      "model-overview",
      "design",
      "agent",
      "mcp",
    ]);
    // `motion` keeps its URL; every other row's URLs are rules, old → new, in the same order.
    expect(rows[0]).toEqual({ id: "motion", olds: ["/motion"], news: ["/motion"] });
    const fromRules = Object.fromEntries(rules.map(({ rule }) => [rule.from, rule.to]));
    const documented = rows
      .slice(1)
      .flatMap(({ olds, news }) => olds.map((old, index) => [old, news[index]]));
    expect(Object.fromEntries(documented)).toEqual(
      Object.fromEntries(
        Object.entries(fromRules).filter(([from]) => from !== "/" && from !== "/studios/game/*"),
      ),
    );
    // Each row has an example in MIGRATION; the second table: /studios/game is Game's.
    expect(rows.slice(1).every(({ id }) => MIGRATION.some(([route]) => route === id))).toBe(true);
    expect(fromRules["/studios/game/*"]).toBe("/game/*");
  });
});
