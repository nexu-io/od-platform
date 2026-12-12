$rules[0] as $active | $details[0] as $sets | $pages[0] as $response |
($response[0].total_count) as $count |
[$response[].check_runs[]] as $checks |
select(($count|type)=="number" and $count>0 and
  all($response[]; .total_count==$count and (.check_runs|type=="array")) and
  ($checks|length)==$count and ($checks|map(.id)|unique|length)==$count and
  all($checks[]; .head_sha==$branch.sha and (.id|type=="number" and .>0))) |
select(($active|map(.ruleset_id)|unique)==($sets|map(.id)|sort) and
  all($active[]; .ruleset_source==$repo and .ruleset_source_type=="Repository") and
  any($active[]; .type=="deletion") and any($active[]; .type=="non_fast_forward")) |
([$active[]|select(.type=="pull_request")|.parameters.required_approving_review_count]|max) as $votes |
select(($votes|type)=="number" and $votes>=1) |
[$active[]|select(.type=="required_status_checks")|.parameters.required_status_checks[]] as $required |
(["harness-gates / harness-gates"] + if $repo=="nexu-io/od-platform" then ["browser-tests"] else [] end) as $expected |
select(($required|map(.context)|sort)==($expected|sort) and all($required[]; .integration_id==15368)) |
[$required[] as $rule |
  [$checks[]|select(.name==$rule.context)] as $matches |
  if ($matches|length)==0 or any($matches[]; .app.id!=$rule.integration_id or
      (.check_suite.id|type!="number" or .<=0)) then error("Missing or unexpected check provider")
  else {context:$rule.context,appId:$rule.integration_id,
    observations:[$matches[]|{id,suiteId:.check_suite.id,status,conclusion}]} end] as $identities |
{repo:$repo,branch:"main",head:$branch.sha,classic:$branch.classic,
  rulesSha256:$digest,rules:$active,rulesets:$sets,approvals:$votes,checks:$identities}
