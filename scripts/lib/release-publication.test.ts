import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const check = join(root, "scripts/check-release-publication.sh");
const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
const name = "@opendesignai/contracts";
const version = "1.0.0-alpha.2";

function simulate(mode: string) {
  using temporary = tempDirectory("od-release-publication-");
  const dir = temporary.path;
  mkdirSync(join(dir, "package"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "package/package.json"),
    JSON.stringify({
      name,
      publishConfig: { tag: "alpha" },
      version: mode === "build-metadata" ? `${version}+build` : version,
    }),
  );
  const tarball = join(dir, "contracts.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", dir, "package"]);
  const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
  const record = {
    name,
    version,
    dist: { integrity: mode === "different" ? "sha512-drift" : integrity },
  };
  const old = "1.0.0-alpha.1";
  const data = {
    "dist-tags": { alpha: version },
    name: mode === "wrong-package" ? "@example/other" : name,
    versions:
      mode === "empty"
        ? {}
        : {
            [old]: { ...record, version: old },
            ...(["same", "different"].includes(mode) && { [version]: record }),
          },
    time: {
      [old]: "2026-12-08T00:00:00Z",
      ...(["same", "different", "unpublished"].includes(mode) && {
        [version]: "2026-12-09T00:00:00Z",
      }),
    },
  };
  writeFileSync(join(dir, "registry.json"), JSON.stringify(data));
  writeFileSync(
    join(dir, "bin/curl"),
    `#!/bin/sh
test "$SCENARIO" != offline || exit 22
cat "$RUNNER_TEMP/registry.json"
if [ "$SCENARIO" = not-found ]; then printf '\\n404'; else printf '\\n200'; fi
`,
    { mode: 0o755 },
  );
  return spawnSync(
    "bash",
    [
      "-e",
      "-c",
      'export PATH="$1/bin:$PATH" RUNNER_TEMP="$1" SCENARIO="$2"; bash "$3" "$4"',
      "fixture",
      dir,
      mode,
      check,
      tarball,
    ],
    { encoding: "utf8" },
  );
}

describe("exact release publication preflight", () => {
  it.each([
    ["same", "published"],
    ["new", "unpublished"],
  ])("classifies %s registry evidence", (mode, expected) => {
    const result = simulate(mode);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(expected);
  });
  it.each([
    "different",
    "unpublished",
    "wrong-package",
    "offline",
    "not-found",
    "empty",
    "build-metadata",
  ])("fails closed for %s", (mode) => {
    expect(simulate(mode).status).not.toBe(0);
  });
  it.each([
    [false, ["contract-index.json", "release-manifest.json"], 0],
    [false, ["fake-contract-index.json.bak", "not-release-manifest.json"], 1],
    [false, ["contract-index.json"], 1],
    [true, ["contract-index.json", "release-manifest.json"], 1],
  ] as const)("requires exact archived assets: draft=%s names=%j", (isDraft, names, status) => {
    const filter = /jq -e '(\.isDraft == false[^']+)'/.exec(release)?.[1];
    expect(filter).toBeDefined();
    const result = spawnSync("bash", ["-e", "-c", 'jq -e "$1"', "fixture", filter!], {
      input: JSON.stringify({ isDraft, assets: names.map((assetName) => ({ name: assetName })) }),
      encoding: "utf8",
    });
    expect(result.status).toBe(status);
  });

  it("checks exact publication before archiving and never republishes a verified version", () => {
    expect(release).toContain("Reject reused npm versions before archiving");
    expect(release).toContain("Existing npm version has no prior immutable release evidence");
    expect(release).toContain("PUBLICATION_CHECK_SHA256");
    expect(release).toContain("Verified existing $name@$version; skipping publication.");
    expect(release).not.toContain('npm view "$name@$dist_tag"');
    expect(release).toContain("environment: npm");
    expect(release).toContain("id-token: write");
  });
});

function publish(scenario: string) {
  using temporary = tempDirectory("od-release-publish-");
  const dir = join(temporary.path, "packages");
  mkdirSync(dir);
  mkdirSync(join(dir, "package"));
  writeFileSync(join(dir, "check-release-publication.sh"), readFileSync(check));
  for (const pkg of ["contracts", "shell-sdk"]) {
    const packageName = "@opendesignai/" + pkg;
    writeFileSync(
      join(dir, "package/package.json"),
      JSON.stringify({ name: packageName, version, publishConfig: { tag: "alpha" } }),
    );
    const archive = join(dir, pkg + ".tgz");
    execFileSync("tar", ["-czf", archive, "-C", dir, "package"]);
    const integrity =
      "sha512-" + createHash("sha512").update(readFileSync(archive)).digest("base64");
    const old = "1.0.0-alpha.1";
    const record = {
      name: packageName,
      version,
      dist: {
        integrity:
          scenario === "drift" || scenario === "existing-drift" ? "sha512-drift" : integrity,
      },
    };
    const missing = {
      name: packageName,
      versions: { [old]: { ...record, version: old } },
      time: { [old]: "earlier" },
      "dist-tags": { alpha: old },
    };
    writeFileSync(join(dir, pkg + ".missing"), JSON.stringify(missing));
    writeFileSync(
      join(dir, pkg + ".visible"),
      JSON.stringify({
        ...missing,
        versions: { [version]: record },
        time: { [version]: "now" },
        "dist-tags": { alpha: scenario === "tag" ? old : version },
      }),
    );
  }
  if (scenario.startsWith("existing")) writeFileSync(join(dir, "contracts.sent"), "");
  function stub(command: string, script: string) {
    writeFileSync(join(dir, command), "#!/bin/bash\nset -eu\n" + script, { mode: 0o755 });
  }
  stub(
    "npm",
    `
    if [[ $1 == --version ]]; then exit 0; fi
    [[ $1 == publish ]]
    echo "$2" >> events
    [[ $SCENARIO != denied ]] || exit 1
    touch "\${2%.tgz}.sent"
  `,
  );
  stub(
    "sleep",
    `
    [[ $(wc -l < events) -lt 15 ]]
    echo "wait $1" >> events
    if [[ $SCENARIO == timeout ]]; then /bin/sleep "$1"; fi
  `,
  );
  stub(
    "curl",
    `
    pkg=contracts
    if [[ $* == *shell-sdk* ]]; then pkg=shell-sdk; fi
    code=200
    data=$pkg.missing
    if [[ -f $pkg.sent ]]; then
      echo "read $pkg" >> events
      case "$SCENARIO" in
        delayed)
          if [[ ! -f $pkg.first ]]; then touch "$pkg.first"; code=404
          elif [[ ! -f $pkg.second ]]; then touch "$pkg.second"
          else data=$pkg.visible; fi ;;
        timeout) code=404 ;;
        forbidden) code=403 ;;
        offline) exit 7 ;;
        *) data=$pkg.visible ;;
      esac
    fi
    if [[ $* == *--fail* && $code != 200 ]]; then exit 22; fi
    cat "$data"
    if [[ $* == *--write-out* ]]; then printf '\\n%s' "$code"; fi
  `,
  );
  writeFileSync(join(dir, "events"), "");
  const step = release.split(" - name: Publish contracts, then shell SDK")[1]!.split("run: |")[1]!;
  const result = spawnSync(
    "bash",
    ["-eo", "pipefail", "-c", 'export PATH="$RUNNER_TEMP/packages:$PATH"\n' + step],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 5000,
      env: {
        RUNNER_TEMP: temporary.path,
        SCENARIO: scenario,
        PUBLICATION_TIMEOUT: scenario === "timeout" ? "2" : "900",
      },
    },
  );
  return { ...result, events: readFileSync(join(dir, "events"), "utf8").trim().split("\n") };
}

describe("release publish step", () => {
  it.each(["immediate", "existing"])("publishes only missing packages (%s)", (scenario) => {
    const result = publish(scenario);
    expect(result.status).toBe(0);
    expect(result.events).toEqual([
      ...(scenario === "existing" ? [] : ["./contracts.tgz"]),
      "read contracts",
      "./shell-sdk.tgz",
      "read shell-sdk",
    ]);
  });
  it("waits through a 404 and a stale version list after publish", () => {
    const result = publish("delayed");
    expect(result.status).toBe(0);
    expect(result.events).toEqual(
      ["contracts", "shell-sdk"].flatMap((pkg) => [
        `./${pkg}.tgz`,
        `read ${pkg}`,
        "wait 15",
        `read ${pkg}`,
        "wait 15",
        `read ${pkg}`,
      ]),
    );
  });
  it("fails when publication stays invisible", () => {
    const result = publish("timeout");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Timed out");
  });
  it.each(["drift", "tag", "forbidden", "offline", "existing-drift", "denied"])(
    "stops immediately on %s",
    (scenario) => {
      const result = publish(scenario);
      expect(result.status).not.toBe(0);
      expect(result.events).toEqual([
        ...(scenario === "existing-drift" ? [] : ["./contracts.tgz"]),
        ...(scenario === "denied" ? [] : ["read contracts"]),
      ]);
    },
  );
});
