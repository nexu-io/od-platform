// What may change which files Oxlint checks, besides `.oxlintrc.json` at the root. Oxlint also
// loads nested config files (which replace the root config for their subtree), reads
// `.eslintignore`, and skips every file that `.gitignore` matches, tracked or not. Each of these
// can turn lint off for real code without touching the reviewed root config, so none may exist.

const CONFIG_FILE = /(^|\/)(\.oxlintrc(\.[^/]*)?|oxlint\.config\.[^/]+|\.eslintignore)$/;
const ROOT_CONFIG = ".oxlintrc.json";

/**
 * @param {{ tracked: string[], ignoredTracked: string[] }} files repository-relative paths:
 *   every tracked file, and the tracked files that an ignore rule matches
 * @returns {string[]} one message per violation, empty when there is none
 */
export function lintScopeViolations({ tracked, ignoredTracked }) {
  const configs = tracked.filter((file) => file !== ROOT_CONFIG && CONFIG_FILE.test(file));
  return [
    ...configs.map(
      (file) =>
        `${file}: lint configuration outside the root .oxlintrc.json. Remove it; exemptions are ` +
        "overrides in .oxlintrc.json with a reason in docs/harness.md.",
    ),
    ...ignoredTracked.map(
      (file) =>
        `${file}: tracked but matched by an ignore rule, so Oxlint skips it. Remove the ignore ` +
        "rule that matches it, or stop tracking the file.",
    ),
  ];
}
