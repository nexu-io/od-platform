import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

it("uses the healthy Orbit observation and rejects a candidate built before it changed", () => {
  using dir = tempDirectory("gr-a-gateway-assets-");
  const predecessor = `sha256:${"a".repeat(64)}`;
  const candidate = `sha256:${"b".repeat(64)}`;
  const deployments = join(dir.path, "deployed.json");

  const writeObservation = (current: string) =>
    writeFileSync(
      deployments,
      JSON.stringify({
        deployed: [
          { app_id: "another-app", health: "healthy", digest: candidate },
          { app_id: "gateway", health: "healthy", digest: current },
        ],
      }),
    );

  writeFileSync(join(dir.path, "orbit"), "#!/bin/sh\ncat deployed.json\n", { mode: 0o755 });
  writeFileSync(
    join(dir.path, "docker"),
    `#!/bin/sh
printf '%s\\n' '{"config":{"Labels":{"ai.opendesign.gateway.gra-predecessor":"${predecessor}"}}}'
`,
    { mode: 0o755 },
  );
  const script = join(import.meta.dirname, "check-gra-gateway-assets.sh");
  const check = (...args: string[]) =>
    execFileSync("/bin/bash", [script, "gr-a-lane", "gateway", ...args], {
      cwd: dir.path,
      env: { PATH: `${dir.path}:/usr/bin:/bin` },
      stdio: "pipe",
      encoding: "utf8",
    }).trim();

  writeObservation(predecessor);
  expect(check()).toBe(predecessor);
  expect(check(candidate)).toBe(predecessor);
  expect(() => check("")).toThrow("Invalid candidate digest");

  writeObservation(candidate);
  expect(() => check(candidate)).toThrow("gr-a now serves");
});
