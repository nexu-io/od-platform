#!/usr/bin/env bash
# Offline provider replay, including same-name check spoofing and missing pages.
set -euo pipefail
repo=nexu-io/od-platform
rules=$(jq -cn --arg repo "$repo" '
  [[{type:"deletion"},{type:"non_fast_forward"},
    {type:"pull_request",parameters:{required_approving_review_count:1}},
    {type:"required_status_checks",parameters:{required_status_checks:
      ["browser-tests","harness-gates / harness-gates"]|map({context:.,integration_id:15368})}}]
    |map(.+{ruleset_source:$repo,ruleset_source_type:"Repository",ruleset_id:1})]')
pages=$(jq -cn --argjson rules "$rules" '
  [$rules[0][-1].parameters.required_status_checks|to_entries|map({
    total_count:2,check_runs:[{id:(.key+1),name:.value.context,app:{id:15368},
    check_suite:{id:3},head_sha:"a"}]})]')
verify() {
  jq -en --arg repo "$repo" --argjson branch '{"sha":"a"}' --arg digest example \
    --argjson rules "$rules" --argjson details '[[{"id":1}]]' --argjson pages "$1" \
    -f scripts/delivery-gates.jq >/dev/null
}
verify "$pages"
for change in '.[0][1].check_runs[0].app.id=1' '.[0][1].total_count=1' 'del(.[0][1])' \
  '.[0][1].check_runs[0].id=1' '.[0][0].check_runs[0].head_sha="b"'; do
  if verify "$(jq -c "$change" <<<"$pages")" 2>/dev/null; then exit 1; fi
done
rules=$(jq -c 'del(.[0][-1].parameters.required_status_checks[0])' <<<"$rules")
if verify "$pages"; then exit 1; fi
