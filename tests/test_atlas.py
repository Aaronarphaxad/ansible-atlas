"""Smoke tests for Ansible Atlas, run against example-repo/.

    python -m unittest discover -s tests -v
"""
import base64
import hashlib
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import atlas  # noqa: E402

EXAMPLE = ROOT / "example-repo"


class AtlasTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = atlas.Atlas(EXAMPLE).build()
        cls.E = cls.model["entities"]

    def test_parses_the_example_repo(self):
        c = self.model["meta"]["counts"]
        self.assertEqual((c["playbook"], c["role"], c["script"]), (4, 4, 3))
        self.assertTrue(self.E["inv:inventories/staging"]["default"])   # from ansible.cfg

    def test_host_patterns_and_variable_precedence(self):
        play = self.E["play:playbooks/web.yml#0"]   # hosts: web:!app-stg-web02
        self.assertEqual(play["resolved"]["inv:inventories/staging"]["hosts"],
                         ["host:inv:inventories/staging:app-stg-web01"])
        port = next(v for v in self.E["host:inv:inventories/staging:app-stg-web01"]["vars"] if v["k"] == "http_port")
        self.assertEqual(port["v"], 9090)            # host_vars beats the group value (8080)

    def test_variable_usage(self):
        ctxs = {u["ctx"] for u in self.E["var:http_port"]["uses"]}
        self.assertTrue({"template", "args.port"} <= ctxs)

    def test_tags_are_inherited(self):
        steps = self.model["plans"]["pb:playbooks/web.yml"][0]["steps"]
        deploy = next(s for s in steps if self.E[s["t"]]["label"] == "Deploy site config")
        self.assertEqual(deploy["tags"], ["config", "nginx"])   # task tag + roles: entry tag

    def test_scripts(self):
        how = {e["path"]: e["summary"][0] for e in self.E.values() if e["type"] == "script"}
        self.assertEqual(how["scripts/backup-db.sh"], "Run on the control node")
        self.assertIn("Not referenced", how["scripts/rotate-logs.sh"])

    def test_markdown_notes_are_embedded_for_preview(self):
        note = self.model["files"]["docs/runbook.md"]
        self.assertEqual(note["kind"], "notes")
        self.assertIn("# Web tier runbook", note["text"])

    def test_checks(self):
        rules = {f["rule"] for f in self.model["findings"]}
        self.assertTrue({"plaintext-secret", "undefined-var"} <= rules)

    def test_secrets_are_masked(self):
        text = self.model["files"]["inventories/staging/group_vars/all/main.yml"]["text"]
        self.assertIn("db_password: " + atlas.REDACTED, text)
        self.assertNotIn("text", self.model["files"]["inventories/staging/group_vars/all/vault.yml"])
        # PEM markers are built at runtime so this file never contains a literal key header.
        pem = "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIE\n-----END RSA " + "PRIVATE KEY-----"
        out = atlas.redact_text("api_token: abc123\nuser: bob\n" + pem)
        self.assertNotIn("abc123", out)
        self.assertNotIn("MIIE", out)
        self.assertIn("user: bob", out)

    def test_writes_one_locked_down_html_file(self):
        with tempfile.TemporaryDirectory() as d:
            atlas.main([str(EXAMPLE), "-o", str(Path(d) / "map.html"), "--no-open"])
            self.assertEqual([p.name for p in Path(d).iterdir()], ["map.html"])
            html = (Path(d) / "map.html").read_text(encoding="utf-8")
        self.assertIn("default-src 'none'", html)          # browser blocks all network requests
        self.assertIn(atlas.GENERATED_MARKER, html)        # so the hook/CI can refuse to commit it
        self.assertNotIn(atlas.GENERATED_MARKER, atlas.load_template())
        self.assertNotIn("@include", html)                  # every viewer component was inlined

    def test_csp_allows_only_the_viewer_script(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "map.html"
            atlas.main([str(EXAMPLE), "-o", str(out), "--no-open"])
            html = out.read_text(encoding="utf-8")
            if os.name == "posix":
                self.assertEqual(out.stat().st_mode & 0o777, 0o600)   # only you can read it
        self.assertNotIn("'unsafe-inline'; style", html)
        script = re.search(r"<script>(.*?)</script>", html, re.S).group(1)
        digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        self.assertIn(f"script-src 'sha256-{digest}'", html)

    def test_hostile_repo_cannot_read_outside_or_hang(self):
        with tempfile.TemporaryDirectory() as outside, tempfile.TemporaryDirectory() as repo:
            secret = Path(outside) / "secret.yml"
            secret.write_text("stolen: TOPSECRETVALUE\n")
            r = Path(repo)
            (r / "site.yml").write_text(
                "- hosts: all\n  tasks:\n    - include_vars: " + str(secret) + "\n"
                "    - import_tasks: ../" + Path(outside).name + "/secret.yml\n")
            (r / "link.yml").symlink_to(secret)
            bomb = "a: &a [x,x,x,x,x,x,x,x,x,x]\n" + "".join(
                f"{c}: &{c} [*{p},*{p},*{p},*{p},*{p},*{p},*{p},*{p},*{p},*{p}]\n"
                for p, c in zip("abcdefgh", "bcdefghi"))
            (r / "bomb.yml").write_text(bomb)
            (Path(repo) / "x-->").mkdir()
            model = atlas.Atlas(r).build()
            dumped = json.dumps(model, default=str)
            self.assertNotIn("TOPSECRETVALUE", dumped)
            self.assertNotIn("link.yml", model["files"])                          # symlink out of the repo
            self.assertTrue(any("bomb.yml" in w and "alias" in w for w in model["meta"]["warnings"]))
            html = atlas.render_html(dict(model, meta=dict(model["meta"], repo="evil--><b>x")))
            head = html.split("<script>")[0]                 # the comment; data inside the script is JSON-escaped
            self.assertNotIn("--><b>", head)
            self.assertIn("evil--__b_x", head)

    def test_default_output_is_a_private_folder_in_home(self):
        with tempfile.TemporaryDirectory() as d:
            old = {k: os.environ.get(k) for k in ("HOME", "USERPROFILE")}
            os.environ["HOME"] = os.environ["USERPROFILE"] = d
            try:
                atlas.main([str(EXAMPLE), "--no-open"])
            finally:
                for k, v in old.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
            out = Path(d) / "ansible-atlas-maps" / "example-repo.html"
            self.assertTrue(out.is_file())
            if os.name == "posix":
                self.assertEqual(out.stat().st_mode & 0o777, 0o600)
                self.assertEqual(out.parent.stat().st_mode & 0o777, 0o700)



class FieldNotesTests(unittest.TestCase):
    """The Field Notes tab: deterministic notes, links and topics from comments and docs."""

    @classmethod
    def setUpClass(cls):
        cls.fn = atlas.Atlas(EXAMPLE).build()["fieldnotes"]
        cls.by_title = {n["title"]: n for n in cls.fn["notes"]}

    def test_comment_is_anchored_to_the_task_below_it(self):
        n = self.by_title["Deploy site config"]
        self.assertEqual(n["file"], "roles/nginx/tasks/main.yml")
        self.assertTrue(n["anchor_id"].startswith("task:"))
        self.assertEqual(n["source"], "code")

    def test_commands_units_and_labels_come_from_the_text(self):
        n = self.by_title["Deploy site config"]
        self.assertEqual(n["cmds"], ["sudo nginx -t\njournalctl -u nginx -n 50 --no-pager"])
        self.assertIn("nginx", n["units"])
        kinds = dict(n["kinds"])
        self.assertIn("gotcha", kinds)          # "NOT" / "never"
        self.assertIn("howto", kinds)           # has a command
        self.assertTrue(kinds["gotcha"].startswith("“"))   # the matched words are kept as the reason

    def test_shell_variables_are_defined_and_used(self):
        self.assertEqual(self.fn["shellvars"]["V"][0]["line"], 'V="--vault-password-file ~/.ansible/staging.vault"')
        deploy = self.by_title["Deploy"]
        self.assertIn("V", deploy["uses"])
        self.assertIn("file:inventories/staging/hosts.yml", deploy["refs"])   # exact path match

    def test_topics_come_from_names_and_carry_repo_facts(self):
        nginx = next(t for t in self.fn["topics"] if t["id"] == "nginx")
        self.assertIn("role:nginx", [s["id"] for s in nginx["subjects"]])
        self.assertIn("/etc/nginx/conf.d/app.conf", [p["path"] for p in nginx["paths"]])
        self.assertIn(self.by_title["Deploy site config"]["id"], nginx["notes"])

    def test_no_sources_means_no_notes(self):
        fn = atlas.Atlas(EXAMPLE, sources=False).build()["fieldnotes"]
        self.assertEqual(fn["notes"], [])
        self.assertTrue(fn.get("off"))

    def test_notes_use_the_redacted_text(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "site.yml").write_text("# Log in with password: hunter2secret99 then run the deploy\n- hosts: all\n  tasks: []\n")
            fn = atlas.Atlas(Path(d)).build()["fieldnotes"]
            self.assertTrue(fn["notes"])
            self.assertNotIn("hunter2secret99", json.dumps(fn))

    def test_disabled_code_and_boilerplate_are_not_notes(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "site.yml").write_text("# Managed by Ansible. Do not edit.\n# - name: old task\n#   debug: msg=x\n- hosts: all\n  tasks: []\n")
            self.assertEqual(atlas.Atlas(Path(d)).build()["fieldnotes"]["notes"], [])

    def test_unit_names_are_validated(self):
        self.assertTrue(atlas.UNIT_NAME_RE.match("tlef-deploy@biocbot.timer"))
        self.assertFalse(atlas.UNIT_NAME_RE.match("OnFailure=x.service"))
        self.assertFalse(atlas.UNIT_NAME_RE.match(".service"))

if __name__ == "__main__":
    unittest.main()
