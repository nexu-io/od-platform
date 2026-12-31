import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).with_name("publish-envelope.py"))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)

class PublisherTests(unittest.TestCase):
    def test_end_to_end_and_denials(self):
        sha, source, digest, app_id = "a"*40, "b"*40, "sha256:"+"c"*64, "d"*8+"-dddd-dddd-dddd-"+"d"*12
        host, repo, fixed = "od-pr-platform-42.powerformer.net", p.REPO, p.FIXED_TEST_APP
        identity = dict(repo=repo, pr=42, sha=sha, sourceSha=source, testBaseDigest=digest[7:])
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as bundle:
            bundle.writestr("provenance.json", json.dumps(identity))
            bundle.writestr("graph/index.html", "<h1>Example</h1>")
            bundle.writestr("graph/preview.css", "body {}")
        with self.assertRaises(ValueError):
            p.read_graph(archive.getvalue(), dict(identity, pr=43))
        access = dict(id=app_id, aud="e"*64, domain=host, type="self_hosted",
                      self_hosted_domains=[host], destinations=[{"type":"public","uri":host}],
                      allowed_idps=["qa"], policies=[dict(decision="allow", include=[{"email_domain":{"domain":"example.test"}}])],
                      session_duration="1h", http_only_cookie_attribute=True, options_preflight_bypass=False)
        config = dict(domain="powerformer.net", accessIssuer=p.ISSUER, reservedAudiences=["f"*64],
                      sources=[dict(repo=repo, app="platform-pilot", hostLabel="platform", workflowId=7)])
        obs = dict(environment_id="test", app_id=fixed, health="healthy", release_id="release",
                   observed_at=datetime.now(timezone.utc).isoformat(), observed_digest=digest)
        target = dict(environment_id="test", app_id=fixed, config_json=json.dumps(dict(
            namespace="openmotion", cluster="refly-test-eks", url="http://od-platform-gateway.openmotion.svc.cluster.local")))
        responses = {
            ("orbit","apps","get",fixed): dict(app={"id":fixed}, targets=[target], observations=[obs]),
            ("orbit","apps","desired-revisions",fixed,"test"): dict(items=[dict(generation=1, digest=digest, deploymentId="dep", status="succeeded")]),
            ("orbit","releases","list",fixed,"--query","limit=100","--query","offset=0"): dict(items=[dict(id="release",app_id=fixed,digest=digest)]),
            ("orbit","deployments","get","dep"): dict(deployment=dict(id="dep", app_id=fixed, environment_id="test", release_id="release", status="succeeded")),
            ("cf","zero-trust","organization","get","--quiet"): dict(auth_domain=p.ISSUER[8:]),
            ("cf","zero-trust","access","applications","get",app_id,"--quiet"): access,
        }
        github = {
            "actions/variables/OD_PR_PREVIEW_REVOCATION_ENABLED": dict(value="true"),
            "actions/variables/OD_PR_PREVIEW_PILOT_RECEIPTS": dict(value=json.dumps([dict(pr=42,sha=sha)])),
            "actions/workflows/pr-preview-revoke.yml": dict(state="active",path=".github/workflows/pr-preview-revoke.yml"),
            "pulls/42": dict(number=42,state="open",merged=False,changed_files=1,head=dict(sha=sha,repo={"full_name":repo}),
                             base=dict(sha=source,ref="main",repo={"full_name":repo})),
            f"compare/{source}...{sha}": dict(files=[dict(filename="fixtures/pr-preview/index.html")]),
            "actions/runs/17": dict(id=17,workflow_id=7,head_sha=source,head_repository={"full_name":repo,"id":1482228800},head_branch="main",
                                   repository={"full_name":repo,"id":1482228800},path=".github/workflows/pr-preview-build.yml",
                                   event="workflow_dispatch",status="completed",conclusion="success"),
            "actions/workflows/pr-preview-build.yml": dict(id=7,path=".github/workflows/pr-preview-build.yml",state="active"),
            "actions/artifacts/18": dict(id=18,name="od-frontend-preview",expired=False,size_in_bytes=len(archive.getvalue()),
                digest="sha256:"+p.digest(archive.getvalue()),workflow_run=dict(id=17,head_sha=source,head_branch="main",repository_id=1482228800,head_repository_id=1482228800)),
        }
        original_call = p.call
        def call(*args, data=None):
            if args[0]=="node":
                return original_call(*args,data=data)
            if args[0]=="gh":
                path=args[-1].removeprefix(f"repos/{repo}/")
                return archive.getvalue() if path.endswith("/zip") else json.dumps(github[path]).encode()
            return json.dumps(responses[args]).encode()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            subprocess.run(["node","-e","const c=require('node:crypto'),f=require('node:fs');const k=c.generateKeyPairSync('ed25519');f.writeFileSync(process.argv[1],k.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});f.writeFileSync(process.argv[2],k.publicKey.export({type:'spki',format:'pem'}));",str(root/"key"),str(root/"pub")],check=True)
            (root/"config").write_text(json.dumps(config))
            (root/"access").write_text(json.dumps(access))
            args=["publisher","--pr","42","--run","17","--artifact","18","--ttl-minutes","1","--sha",sha,
                  "--test-base-digest",digest,"--access-app-id",app_id,"--gateway-config",str(root/"config"),
                  "--approved-access",str(root/"access"),"--private-key",str(root/"key"),"--output",str(root/"envelope")]
            with patch.object(sys,"argv",args),patch.object(p,"call",side_effect=call):
                with self.assertRaises(ValueError): p.registered(43,sha)
                with self.assertRaises(ValueError): p.registered(42,"0"*40)
                for target, changes in [
                    ("actions/runs/17", [dict(id=19), dict(head_sha=sha), dict(head_branch="other"),
                        dict(path="other"), dict(event="push"), dict(conclusion="failure"), dict(repository={"id":1})]),
                    ("actions/artifacts/18", [dict(digest="sha256:"+"0"*64), dict(expired=True),
                        dict(workflow_run=dict(github["actions/artifacts/18"]["workflow_run"], id=19))]),
                ]:
                    for change in changes:
                        with self.subTest(target=target, change=change), patch.dict(github[target], change):
                            with self.assertRaises(ValueError): p.main()
                            self.assertFalse((root/"envelope").exists())
                p.main()
                self.assertEqual((root/"envelope").stat().st_mode & 0o777,0o600)
                with self.assertRaises(FileExistsError): p.main()
                responses[("orbit","apps","desired-revisions",fixed,"test")]=dict(items=[dict(generation=1,deployment_id="dep",release_id="release")])
                p.baseline(digest)
                with self.assertRaises(ValueError): p.access_binding(app_id,host,access,[access["aud"]])
                with self.assertRaises(ValueError): p.access_binding(app_id,host,dict(access,allowed_idps=[]),config["reservedAudiences"])
                github["actions/artifacts/18"]["digest"]="sha256:"+"0"*64
                with self.assertRaises(ValueError): p.accepted_artifact(42,sha,17,18,7)
                (root/"config").write_text(json.dumps(dict(config,reservedAudiences=[])))
                with self.assertRaises(ValueError): p.main()
                (root/"config").write_text(json.dumps(config))
                obs["observed_at"]="2000-01-01T00:00:00Z"
                with self.assertRaises(ValueError): p.baseline(digest)
            subprocess.run(["node","--input-type=module","-e",
                "import{readFileSync as r}from'node:fs';import{verifyReceipt,validateBundle}from'./apps/gateway/src/preview/model.ts';const e=JSON.parse(r(process.argv[1]));const{receipt}=verifyReceipt(e.receipt,r(process.argv[2],'utf8'),JSON.parse(r(process.argv[3])).sources,'powerformer.net','test');validateBundle(e.files,receipt);",
                str(root/"envelope"),str(root/"pub"),str(root/"config")],check=True)
if __name__ == "__main__":
    unittest.main()
