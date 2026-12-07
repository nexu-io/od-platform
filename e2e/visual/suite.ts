import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type BrowserContextOptions } from "@playwright/test";
import { visualRegression } from "../env.ts";
import { capture } from "./capture.ts";
import type { VisualScenario } from "./capture.ts";
import { comparePixels } from "./pixels.ts";
import { visualOutput, visualProfiles } from "./profiles.ts";
import { compareStructure } from "./structure.ts";

export type { VisualScenario } from "./capture.ts";

type State = Exclude<BrowserContextOptions["storageState"], string | undefined>;

async function restrictedState(path: string, ...origins: string[]): Promise<State> {
  const hosts = origins.map((origin) => new URL(origin).hostname);
  if (hosts.some((host) => host === "open-design.ai" || host.endsWith(".open-design.ai"))) {
    throw new Error("Signed-in capture requires a test origin");
  }
  const state = JSON.parse(await readFile(path, "utf8")) as State;
  return {
    cookies: state.cookies.filter((cookie) => hosts.includes(cookie.domain)),
    origins: state.origins.filter((entry) => origins.includes(entry.origin)),
  };
}

async function visualTargets(scenario: VisualScenario) {
  const production = "https://apps.open-design.ai";
  const lane = new URL(visualRegression.lane).origin;
  const { auth, legacyOrigin, legacyAuth } = visualRegression;

  const lanePath = scenario.lanePath ?? scenario.path;
  const targets: Parameters<typeof capture>[2][] = [
    { name: "production-public", origin: production, path: scenario.path },
    { name: "gr-a-public", origin: lane, path: lanePath },
  ];
  if (auth) {
    const path = scenario.signedInPath ?? lanePath;
    const origin = new URL(path, lane).origin;
    targets.push({
      name: "gr-a-signed-in",
      origin,
      path,
      state: await restrictedState(
        auth,
        origin,
        ...(scenario.authOrigin ? [scenario.authOrigin] : []),
      ),
    });
  }
  if (scenario.legacyPath && legacyOrigin && legacyAuth) {
    const origin = new URL(legacyOrigin).origin;
    targets.push({
      name: "legacy-test-signed-in",
      origin,
      path: scenario.legacyPath,
      state: await restrictedState(legacyAuth, origin),
    });
  }
  return targets;
}

export function registerVisualScenarios(scenarios: readonly VisualScenario[]) {
  for (const scenario of scenarios) {
    test(scenario.id, async ({ browser }, info) => {
      if (scenario.timeout !== undefined) info.setTimeout(scenario.timeout);
      const profile = visualProfiles.find(({ name }) => name === info.project.name);
      if (!profile) throw new Error("Unknown visual profile");
      const { viewport, colorScheme, hasTouch } = profile;
      const { dpr } = visualRegression;
      if (!Number.isInteger(dpr) || dpr < 1 || dpr > 3)
        throw new Error("OD_VISUAL_DPR must be 1, 2 or 3");
      const profileName = dpr === 1 ? profile.name : `${profile.name}-dpr${dpr}`;
      const directory = join(visualOutput, scenario.id, profileName);
      await mkdir(directory, { recursive: true });

      const targets = await visualTargets(scenario);
      const captures = await Promise.allSettled(
        targets.map((target) =>
          capture(
            browser,
            {
              viewport,
              colorScheme,
              hasTouch,
              locale: "en-US",
              timezoneId: "UTC",
              reducedMotion: "reduce",
              deviceScaleFactor: dpr,
              serviceWorkers: "block",
            },
            target,
            scenario,
            directory,
          ),
        ),
      );
      const available = captures.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const missing = targets.filter(
        (target) => !available.some(({ evidence }) => evidence.target === target.name),
      );
      const base = available.find(({ evidence }) => evidence.target === "production-public");
      const lane = available.find(({ evidence }) => evidence.target === "gr-a-public");
      const signed = available.find(({ evidence }) => evidence.target === "gr-a-signed-in");
      const legacy = available.find(({ evidence }) => evidence.target === "legacy-test-signed-in");
      const [pixels, legacyPixels] = await Promise.all([
        base && lane ? comparePixels(browser, base.image, lane.image, directory) : null,
        legacy && signed
          ? comparePixels(browser, legacy.image, signed.image, directory, "legacy-")
          : null,
      ]);
      const compare = (left: typeof base, right: typeof base, labels: boolean) =>
        left && right
          ? compareStructure(left.evidence.structure, right.evidence.structure, labels)
          : null;
      const deltas = {
        anonymous: compare(base, lane, true),
        signedInAgainstPublic: compare(base, signed, false),
        signedInAgainstLegacy: compare(legacy, signed, false),
      };
      const summary = {
        page: scenario.id,
        profile: profileName,
        pixels,
        legacyPixels,
        missing: missing.map(({ name }) => name),
        captures: available.map(({ evidence }) => evidence),
        deltas,
      };
      const structurePath = join(directory, "structure.json");
      await writeFile(structurePath, JSON.stringify(summary, null, 2));
      await info.attach("visual-row", { path: structurePath, contentType: "application/json" });
      expect(summary.missing, "Screenshots that could not be captured").toEqual([]);
      if (scenario.requireReady) {
        const unfinished = summary.captures.filter(({ ready }) => !ready);
        expect(
          unfinished.map(({ target }) => target),
          "Captured pages missing expected UI",
        ).toEqual([]);
      }
      const max = visualRegression.maxDiff;
      if (max !== undefined) {
        const limit = Number(max);
        if (!Number.isFinite(limit) || limit < 0 || limit > 1)
          throw new Error("OD_VISUAL_MAX_DIFF must be in [0, 1]");
        expect(summary.captures.flatMap(({ notes }) => notes)).toEqual([]);
        expect(pixels).not.toBeNull();
        expect(pixels ?? 1).toBeLessThanOrEqual(limit);
        expect(deltas.anonymous?.added).toEqual([]);
        expect(deltas.anonymous?.removed).toEqual([]);
        expect(deltas.anonymous?.moved).toEqual([]);
        expect(deltas.anonymous?.restyled).toEqual([]);
      }
    });
  }
}
