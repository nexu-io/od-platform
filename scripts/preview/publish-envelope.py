#!/usr/bin/env python3
import argparse
from datetime import datetime, timezone
import base64
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path

REPO = "nexu-io/od-platform"
FIXED_TEST_APP = "app_3c25fc36b31149c5a31a993e0ab9ba64"
MAX_BYTES = 16 * 1024 * 1024
GRAPH = {"graph/index.html", "graph/preview.css"}
ISSUER = "https://refly-ai.cloudflareaccess.com"

def require(condition, message):
    if not condition:
        raise ValueError(message)
def canonical(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, sort_keys=True).encode()
def digest(data):
    return hashlib.sha256(data).hexdigest()
def call(*args, data=None):
    result = subprocess.run(args, input=data, capture_output=True, timeout=90,
                            env={k: v for k, v in os.environ.items() if k != "NODE_OPTIONS"})
    require(result.returncode == 0, f"{args[0]} failed; inspect trusted tool status")
    return result.stdout
def gh(path):
    return json.loads(call("gh", "api", "--hostname", "github.com", f"repos/{REPO}/{path}"))
def accepted_artifact(pr, sha, run, artifact, workflow_id):
    pull = gh(f"pulls/{pr}")
    require(pull["number"] == pr and pull["state"] == "open" and pull["merged"] is False and
            pull["head"]["sha"] == sha and pull["head"]["repo"]["full_name"] == REPO and
            pull["base"]["repo"]["full_name"] == REPO and pull["base"]["ref"] == "main",
            "PR no longer matches requested source")
    base = pull["base"]["sha"]
    require(re.fullmatch(r"[a-f0-9]{40}", base), "Invalid base SHA")
    changes = gh(f"compare/{base}...{sha}")["files"]
    def allowed(path):
        return path in {"fixtures/pr-preview/index.html", "fixtures/pr-preview/preview.css"} or (
            path.startswith("docs/") and path.endswith(".md"))
    require(0 < len(changes) == pull["changed_files"] <= 100 and all(
        allowed(item["filename"]) and allowed(item.get("previous_filename", item["filename"]))
        for item in changes), "PR exceeds frontend pilot allowlist")
    build = gh(f"actions/runs/{run}")
    workflow = gh("actions/workflows/pr-preview-build.yml")
    require(build["id"] == run and build["workflow_id"] == workflow["id"] == workflow_id and
            workflow["path"] == ".github/workflows/pr-preview-build.yml" and workflow["state"] == "active" and
            re.fullmatch(r"[a-f0-9]{40}", build["head_sha"]) and
            build["head_repository"]["full_name"] == REPO and build["head_branch"] == "main" and
            build["event"] == "workflow_dispatch" and build["status"] == "completed" and
            build["conclusion"] == "success", "Untrusted or incomplete build")
    metadata = gh(f"actions/artifacts/{artifact}")
    require(metadata["id"] == artifact and metadata["name"] == "od-frontend-preview" and
            metadata["expired"] is False and metadata["workflow_run"]["id"] == run and
            metadata["workflow_run"]["head_sha"] == build["head_sha"] and
            0 < metadata["size_in_bytes"] <= MAX_BYTES + 65536,
            "Artifact does not match trusted build")
    archive = call("gh", "api", "--hostname", "github.com",
                   f"repos/{REPO}/actions/artifacts/{artifact}/zip")
    archive_hash = digest(archive)
    require(metadata["digest"] == f"sha256:{archive_hash}" and len(archive) <= MAX_BYTES + 65536,
            "Artifact archive digest or size mismatch")
    with tempfile.TemporaryDirectory(prefix="od-preview-attestation-") as directory:
        subject = Path(directory) / "od-frontend-preview.zip"
        subject.write_bytes(archive)
        call("gh", "attestation", "verify", str(subject), "--hostname", "github.com", "--repo", REPO,
             "--cert-identity", f"https://github.com/{REPO}/.github/workflows/pr-preview-build.yml@refs/heads/main",
             "--source-ref", "refs/heads/main", "--source-digest", build["head_sha"],
             "--deny-self-hosted-runners", "--predicate-type", "https://slsa.dev/provenance/v1")
    return archive, archive_hash, build["head_sha"]
def read_graph(archive, expected):
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        require(all(not entry.is_dir() or entry.filename == "graph/" for entry in bundle.infolist()),
                "Unexpected artifact directories")
        entries = [entry for entry in bundle.infolist() if not entry.is_dir()]
        names = [entry.filename for entry in entries]
        require(len(names) == 3 and set(names) == GRAPH | {"provenance.json"} and
                sum(entry.file_size for entry in entries) <= MAX_BYTES and
                bundle.getinfo("provenance.json").file_size <= 4096, "Invalid pilot graph")
        require(canonical(json.loads(bundle.read("provenance.json"))) == canonical(expected), "Artifact provenance mismatch")
        graph = {name.removeprefix("graph/"): bundle.read(name) for name in sorted(GRAPH)}
        require(sum(map(len, graph.values())) <= MAX_BYTES, "Invalid graph size")
        return graph
def access_binding(app_id, host, approved, reserved):
    current = json.loads(call("cf", "zero-trust", "access", "applications", "get", app_id, "--quiet"))
    snapshot = {key: value for key, value in current.items() if key not in {"created_at", "updated_at"}}
    require(snapshot == approved, "Access read-back differs from approved snapshot")
    require(current["id"] == app_id and current["domain"] == host and
            current["self_hosted_domains"] == [host] and
            current["destinations"] == [{"type": "public", "uri": host}] and
            current["type"] == "self_hosted" and not current.get("options_preflight_bypass") and
            current["http_only_cookie_attribute"] is True and not current.get("cors_headers") and
            not current.get("allow_iframe") and current["allowed_idps"] and
            all(isinstance(x, str) and x for x in current["allowed_idps"]) and
            re.fullmatch(r"(?:[1-9]|1[0-9]|2[0-4])h", current["session_duration"]),
            "Access must protect the exact preview host")
    def identity(rule):
        if not isinstance(rule, dict) or len(rule) != 1:
            return False
        kind, value = next(iter(rule.items()))
        field = {"email": "email", "email_domain": "domain", "group": "id"}.get(kind)
        return field and isinstance(value, dict) and isinstance(value.get(field), str) and value[field].strip()
    require(current["policies"] and all(policy["decision"] == "allow" and policy["include"] and
            all(identity(rule) for rule in policy["include"]) for policy in current["policies"]),
        "Preview needs approved human identity policies")
    audience = current["aud"]
    require(re.fullmatch(r"[a-f0-9]{64}", audience) and audience not in reserved,
            "Access audience not valid for preview")
    return audience, digest(canonical(snapshot))
def registered(pr, sha):
    enabled = gh("actions/variables/OD_PR_PREVIEW_REVOCATION_ENABLED")["value"]
    pairs = json.loads(gh("actions/variables/OD_PR_PREVIEW_PILOT_RECEIPTS")["value"])
    workflow = gh("actions/workflows/pr-preview-revoke.yml")
    require(enabled == "true" and workflow["state"] == "active" and
            workflow["path"] == ".github/workflows/pr-preview-revoke.yml" and isinstance(pairs, list) and 0 < len(pairs) <= 50 and
            all(type(pair) is dict and set(pair) == {"pr", "sha"} and type(pair["pr"]) is int and
                0 < pair["pr"] <= 9007199254740991 and isinstance(pair["sha"], str) and
                re.fullmatch(r"[a-f0-9]{40}", pair["sha"]) for pair in pairs) and
            len({(pair["pr"], pair["sha"]) for pair in pairs}) == len(pairs) and
            {"pr": pr, "sha": sha} in pairs, "Receipt pair is not registered for revocation")

def baseline(expected):
    app = json.loads(call("orbit", "apps", "get", FIXED_TEST_APP))
    target, = [item for item in app["targets"] if item["environment_id"] == "test"]
    config = json.loads(target["config_json"])
    obs, = [item for item in app["observations"] if item["environment_id"] == "test" and
            item["app_id"] == FIXED_TEST_APP]
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(obs["observed_at"])).total_seconds()
    revisions = json.loads(call("orbit", "apps", "desired-revisions", FIXED_TEST_APP, "test"))
    desired = max(revisions["items"], key=lambda item: item["generation"])
    deployment_id = desired.get("deploymentId") or desired["deployment_id"]
    deployment = json.loads(call("orbit", "deployments", "get", deployment_id))["deployment"]
    releases = json.loads(call("orbit", "releases", "list", FIXED_TEST_APP, "--query", "limit=100", "--query", "offset=0"))
    release, = [item for item in releases["items"] if item["id"] == deployment["release_id"] and item["app_id"] == FIXED_TEST_APP]
    require(app["app"]["id"] == target["app_id"] == deployment["app_id"] == FIXED_TEST_APP and
            config["namespace"] == "openmotion" and config["cluster"] == "refly-test-eks" and
            config["url"] == "http://od-platform-gateway.openmotion.svc.cluster.local" and
            0 <= age <= 900 and obs["health"] == "healthy" and
            obs["observed_digest"] == release["digest"] == desired.get("digest", expected) == expected and
            deployment["environment_id"] == "test" and deployment["status"] == desired.get("status", "succeeded") == "succeeded" and
            deployment["release_id"] == obs["release_id"] == desired.get("release_id", obs["release_id"]) and deployment["id"] == deployment_id,
            "Reviewed Test baseline is not fresh, healthy and converged")

def sign(payload, key):
    require(key.is_file() and not key.is_symlink() and key.stat().st_mode & 0o077 == 0,
            "Signing key must be a private regular file")
    return call("node", "--input-type=module", "-e",
                "import {createPrivateKey,sign} from 'node:crypto';"
                "import {readFileSync} from 'node:fs';"
                "const key=createPrivateKey(readFileSync(process.argv[1]));"
                "if(key.asymmetricKeyType!=='ed25519')process.exit(1);"
                "process.stdout.write(sign(null,readFileSync(0),key).toString('base64'));",
                "--", str(key), data=payload).decode()

def main():
    parser = argparse.ArgumentParser(description="Build a signed Test-only preview envelope")
    parser.add_argument("--ttl-minutes", type=int, default=1440)
    for name in ("pr", "run", "artifact"):
        parser.add_argument(f"--{name}", type=int, required=True)
    for name in ("sha", "test-base-digest", "access-app-id"):
        parser.add_argument(f"--{name}", required=True)
    for name in ("gateway-config", "approved-access", "private-key", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    args = parser.parse_args()
    require(min(args.pr, args.run, args.artifact) > 0 and 1 <= args.ttl_minutes <= 4320,
            "Invalid preview ids or TTL")
    require(re.fullmatch(r"[a-f0-9]{40}", args.sha) and
            re.fullmatch(r"sha256:[a-f0-9]{64}", args.test_base_digest) and
            re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", args.access_app_id),
            "Invalid SHA, baseline digest or Access app ID")
    config = json.loads(args.gateway_config.read_text())
    reserved = config["reservedAudiences"]
    require(config["domain"] == "powerformer.net" and config["accessIssuer"] == ISSUER and
            isinstance(reserved, list) and reserved and all(
                isinstance(aud, str) and re.fullmatch(r"[a-f0-9]{64}", aud) for aud in reserved),
            "Unexpected preview config or reserved audiences")
    organization = json.loads(call("cf", "zero-trust", "organization", "get", "--quiet"))
    require(f"https://{organization['auth_domain']}" == ISSUER, "Wrong Access tenant")
    source, = [entry for entry in config["sources"] if entry["repo"] == REPO]
    require(source["app"] == "platform-pilot" and source["hostLabel"] == "platform" and
            type(source["workflowId"]) is int and source["workflowId"] > 0, "Unexpected pilot source")
    host = f"od-pr-platform-{args.pr}.powerformer.net"
    baseline(args.test_base_digest)
    archive, artifact_hash, source_sha = accepted_artifact(
        args.pr, args.sha, args.run, args.artifact, source["workflowId"])
    identity = dict(repo=REPO, pr=args.pr, sha=args.sha, sourceSha=source_sha,
                    testBaseDigest=args.test_base_digest.removeprefix("sha256:"))
    graph = read_graph(archive, identity)
    audience, policy_hash = access_binding(
        args.access_app_id, host, json.loads(args.approved_access.read_text()),
        reserved)
    registered(args.pr, args.sha)
    files = {name: digest(data) for name, data in graph.items()}
    issued_at = int(time.time() * 1000)
    payload = canonical(dict(
        **identity, environment="test", app=source["app"], host=host, run=args.run,
        artifact=args.artifact, workflowId=source["workflowId"], artifactHash=artifact_hash, accessAudience=audience,
        accessAppId=args.access_app_id, accessPolicyHash=policy_hash,
        issuedAt=issued_at, expiresAt=issued_at + args.ttl_minutes * 60000,
        graphHash=digest(canonical(sorted(files.items()))), files=files,
    ))
    envelope = dict(receipt=dict(payload=payload.decode(), signature=sign(payload, args.private_key)),
                    files={name: base64.b64encode(data).decode() for name, data in graph.items()})
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
        json.dump(envelope, output)
    print(f"Verified Test preview for {REPO}#{args.pr} at {args.sha}; envelope saved (private file).")

if __name__ == "__main__":
    main()
