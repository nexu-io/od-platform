# Motion visual comparison

Run the browser comparison from the workspace root after installing the workspace dependencies and Playwright Chromium.

```sh
OD_VISUAL_AUTH="$HOME/.od-gra/auth.json" pnpm --filter @opendesignai/e2e exec playwright test -c playwright.visual.config.ts
```

The report is `e2e/playwright-report/visual/index.html`. Set `OD_VISUAL_OUT` to a fresh absolute directory to preserve a separate run. The HTML report contains the scenarios from the current invocation. Use Playwright's `--project 390x844-light` or `--grep template-detail` for a narrower run. Set `OD_VISUAL_DPR=2` on a targeted run to compare high-density assets. Each comparison has a side-by-side PNG, a heat map, and JSON with visible landmarks and controls, styling and geometry changes, navigation, and first-paint theme and branding observations.

Production runs in a fresh public context with GET access only. The candidate defaults to gr-a and can be set with `OD_VISUAL_LANE`. `OD_VISUAL_AUTH` enables signed-in captures on the test origin. For a scenario with a legacy test path, set `OD_VISUAL_LEGACY_ORIGIN` and `OD_VISUAL_LEGACY_AUTH` to add a signed-in legacy comparison. Use test accounts and test projects for captures. Keep authentication state files outside the repository and out of CI artifacts.

The report uses a tolerance of 24 per RGB channel and 4 CSS pixels for structural geometry. The report always includes the readiness and network checks for each capture, so loading pages can be identified visually. For a strict gate, set `OD_VISUAL_MAX_DIFF` to a fractional pixel limit between 0 and 1. This also requires the expected public structure to match and the captures to settle.

## Editor and Studio scenarios

Run with `studio.spec.ts` after the config argument to select the editor, Studio, Assets, Brand Kit, Settings and MCP scenarios. Set `OD_VISUAL_LANE_EMPTY` and `OD_VISUAL_LANE_CONTENT` to the UUIDs of an empty test project and a populated test project in the lane. Set `OD_VISUAL_LEGACY_EMPTY` and `OD_VISUAL_LEGACY_CONTENT` to the corresponding UUIDs in the legacy Test SPA. Clone the same official template in each Test environment and use the same Test account for both.
