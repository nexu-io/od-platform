import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import motion from "../../compose/motion-pin.json" with { type: "json" };

const workflow = readFileSync(".github/workflows/build-test-app.yml", "utf8");
const { jobs } = parse(workflow) as {
  jobs: { build: { steps: { id?: string; run?: string }[] } };
};
const check = jobs.build.steps.find((step) => step.id === "product")?.run;
const main = "a".repeat(40);
const pilot = "b".repeat(40);
const other = "c".repeat(40);
const remote = `
git() {
  [[ "$1" == ls-remote && "$3" == https://github.com/nexu-io/opengame.git ]] || return 1
  case "$4" in
    refs/heads/main) sha=${main} ;;
    refs/heads/pilot/mfe) sha=${pilot} ;;
    refs/heads/feature) sha=${other} ;;
    *) return 2 ;;
  esac
  printf '%s\\t%s\\n' "$sha" "$4"
}
`;

it.each([
  ["main tip", main, 0],
  ["pilot/mfe tip", pilot, 1],
  ["feature tip", other, 1],
  ["previous main commit", "d".repeat(40), 1],
] as const)("checks the Game build source against opengame main for %s", (_, source, status) => {
  expect(check).toBeDefined();
  const result = spawnSync("bash", ["-e", "-c", remote + check], {
    env: { APP: "game", SOURCE: source, GITHUB_OUTPUT: "/dev/null" },
    encoding: "utf8",
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(status);
});

it("keeps Motion on the openmotion pilot branch", () => {
  expect(motion).toMatchObject({ repo: "nexu-io/openmotion", branch: "pilot/mfe" });
});
