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

# Drive both repositories through the real collector without network or credentials.
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat > "$dir/gh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == api ]] || exit 1
endpoint=${!#}
repo=$(cut -d/ -f2-3 <<<"$endpoint")
sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
names='["harness-gates / harness-gates"]'
if [[ "$repo" == nexu-io/od-platform ]]; then
  names=$(jq -c '.+["browser-tests"]' <<<"$names")
elif [[ "$repo" != nexu-io/od-harness || "$CASE" == denied ]]; then
  exit 1
fi
case "$endpoint" in
  */rules/branches/main\?*)
    jq -cn --arg repo "$repo" --argjson names "$names" '
      [[{type:"deletion"},{type:"non_fast_forward"}],
       [{type:"pull_request",parameters:{required_approving_review_count:1}},
        {type:"required_status_checks",parameters:{required_status_checks:
          $names|map({context:.,integration_id:15368})}}]]
      | map(map(.+{ruleset_source:$repo,ruleset_source_type:"Repository",ruleset_id:1}))' ;;
  */branches/main)
    jq -cn --arg sha "$sha" '{protected:true,name:"main",commit:{sha:$sha},
      protection:{enabled:false,required_status_checks:{checks:[],contexts:[]}}}' ;;
  */rulesets/1)
    actors='[]'
    if [[ "$CASE" == drift && "$repo" == nexu-io/od-harness ]]; then
      if [[ -e "$MARKER" ]]; then actors='[{"actor_type":"RepositoryRole","bypass_mode":"always"}]'; fi
      touch "$MARKER"
    fi
    jq -cn --arg repo "$repo" --argjson actors "$actors" \
      '{id:1,source:$repo,enforcement:"active",bypass_actors:$actors}' ;;
  */commits/*/check-runs\?*)
    jq -cn --arg sha "$sha" --argjson names "$names" --arg mode "$CASE" --arg repo "$repo" '
      ($names | to_entries | map({id:(.key+1),name:.value,head_sha:$sha,
         app:{id:15368},check_suite:{id:3}})) |
      if $mode=="spoof" and $repo=="nexu-io/od-harness" then
         . + [.[0] + {id:9,app:{id:42}}] else . end |
      length as $count | map({total_count:$count,check_runs:[.]})' ;;
  *) exit 1 ;;
esac
SH
chmod +x "$dir/gh"
export PATH="$dir:$PATH"
CASE=valid bash scripts/snapshot-delivery-gates.sh > "$dir/result"
jq -e '(.branches|map(.repo))==["nexu-io/od-harness","nexu-io/od-platform"] and
  (.branches|map(.checks|length))==[1,2]' "$dir/result" >/dev/null
export MARKER="$dir/read-details"
for mode in spoof denied drift; do
  if CASE=$mode bash scripts/snapshot-delivery-gates.sh > "$dir/result" 2>/dev/null; then exit 1; fi
  test ! -s "$dir/result"
done
