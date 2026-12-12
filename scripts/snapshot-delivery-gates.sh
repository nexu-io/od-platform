#!/usr/bin/env bash
# Read-only operator tool. Run from a trusted checkout with gh authenticated for both repos.
# Write stdout atomically only after both reads succeed. This is evidence, never approval.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
for repo in od-platform od-harness; do
  api="repos/nexu-io/$repo"
  branch() {
    gh api "$api/branches/main" | jq -ceS '
      select(.protected == true and .name == "main" and
        (.commit.sha | test("^[a-f0-9]{40}$")) and
        (.protection.enabled | type == "boolean") and
        (.protection.required_status_checks.contexts | type == "array")) |
      {sha:.commit.sha, classic:.protection}'
  }
  start=$(branch)
  sha=$(jq -r .sha <<<"$start")
  # Classic protection is absent on both branches today. A new classic policy
  # needs an explicit review of the full branch protection response.
  jq -e '.classic.enabled == false and .classic.required_status_checks.contexts == [] and
    .classic.required_status_checks.checks == []' <<<"$start" >/dev/null
  rules() {
    gh api --paginate --slurp "$api/rules/branches/main?per_page=100" |
      jq -ceS 'select(length>0 and all(.[]; type=="array")) | add | select(length>0)'
  }
  rules > "$dir/rules"
  details() {
    jq -er 'map(.ruleset_id) | unique[] | select(type=="number")' "$dir/rules" |
      while read -r id; do
        gh api "$api/rulesets/$id" | jq -ceS --argjson id "$id" --arg repo "nexu-io/$repo" '
          select(.id==$id and .source==$repo and .enforcement=="active" and
            (.bypass_actors|type=="array")) |
          {id,source,enforcement,bypass_actors,updated_at}'
      done | jq -csS .
  }
  details > "$dir/details"
  gh api --paginate --slurp "$api/commits/$sha/check-runs?filter=all&per_page=100" > "$dir/pages"
  rules > "$dir/end"
  cmp "$dir/rules" "$dir/end" >&2
  # Bypass grants can change without changing the effective rule list.
  details > "$dir/end-details"
  cmp "$dir/details" "$dir/end-details" >&2
  [[ "$start" == "$(branch)" ]] || exit 1
  digest=$(cat "$dir/rules" "$dir/details" | shasum -a 256 | cut -d' ' -f1)
  jq -en --arg repo "nexu-io/$repo" --argjson branch "$start" --arg digest "$digest" \
    --slurpfile rules "$dir/rules" --slurpfile details "$dir/details" --slurpfile pages "$dir/pages" \
    -f scripts/delivery-gates.jq > "$dir/$repo.json"
done
jq -s --arg time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{observedAt:$time,branches:.}' "$dir"/*.json
