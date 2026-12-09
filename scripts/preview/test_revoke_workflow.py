import json
import os
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/revoke-preview-record.yml"
REPO = "nexu-io/od-platform"
FIRST = "a" * 40
SECOND = "b" * 40


def metadata(pr, state="open", sha=FIRST, repo=REPO):
    return dict(number=pr, state=state, head=dict(sha=sha, repo=dict(full_name=repo)),
                base=dict(repo=dict(full_name=REPO)))


class RevocationTests(unittest.TestCase):
    def check(self, pairs, responses, raw=None):
        text = WORKFLOW.read_text()
        script = textwrap.dedent(text.split("        run: |\n", 1)[1].split("      - uses:", 1)[0])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            mock = root / "gh"
            mock.write_text("#!/bin/bash\nset -eu\n"
                            "test \"$1\" = api\n"
                            "jq -e --arg key \"$2\" '.[$key]' \"$MOCK_METADATA\"\n")
            mock.chmod(0o700)
            data = root / "data.json"
            data.write_text(json.dumps({f"repos/{REPO}/pulls/{key}": value
                                        for key, value in responses.items()}))
            output = root / "output"
            result = subprocess.run(["bash", "-c", script], capture_output=True, text=True,
                env=dict(PATH=f"{root}:{os.environ['PATH']}", REPO=REPO, RUN_ID="19",
                         RECEIPTS=json.dumps(pairs) if raw is None else raw, RUNNER_TEMP=directory,
                         GITHUB_OUTPUT=str(output), MOCK_METADATA=str(data)), timeout=30)
            pending = root / "preview-revocations.jsonl"
            markers = [json.loads(line) for line in pending.read_text().splitlines()] if pending.exists() else []
            return result.returncode, markers, output.read_text() if output.exists() else ""

    def test_only_closed_or_changed_registered_pairs(self):
        pairs = [dict(pr=1,sha=FIRST),dict(pr=2,sha=FIRST),dict(pr=3,sha=FIRST),dict(pr=3,sha=SECOND)]
        code, markers, output = self.check(pairs, {1:metadata(1),2:metadata(2,"closed"),3:metadata(3,sha=SECOND)})
        self.assertEqual(code, 0)
        self.assertEqual([(m["pr"],m["sha"],m["reason"]) for m in markers],
                         [(2,FIRST,"closed"),(3,FIRST,"head-changed")])
        self.assertEqual(output, "pending=true\n")
        self.assertEqual(self.check([pairs[0]], {1:metadata(1)}), (0, [], ""))

    def test_invalid_registration_or_readback_fails(self):
        pair = dict(pr=1,sha=FIRST)
        for pairs, responses in [
            ([pair,pair], {1:metadata(1)}),
            ([dict(pr=1,sha="../bad")], {1:metadata(1)}),
            ([dict(pr=1,sha=FIRST+"\n")], {1:metadata(1)}),
            ([dict(pr=1.5,sha=FIRST)], {}),
            ([dict(pr=1.0,sha=FIRST)], {}),
            ([dict(pr=i,sha=FIRST) for i in range(1,52)], {}),
            ([pair], {1:metadata(1,repo="fork/repo")}),
            ([pair], {1:metadata(2)}),
            ([pair], {}),
        ]:
            code, _, output = self.check(pairs,responses)
            self.assertNotEqual(code, 0)
            self.assertEqual(output, "")
        code, _, output = self.check([], {}, raw="[]\n[]")
        self.assertNotEqual(code, 0)
        self.assertEqual(output, "")


if __name__ == "__main__":
    unittest.main()
