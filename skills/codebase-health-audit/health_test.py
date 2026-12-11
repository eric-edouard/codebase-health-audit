import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import health

LABELS = {g: f"{g} text" for g in "ABCDE"}
CHECKS = [{"id": t.lower(), "grade": t, "ask": f"Is the {t} property true?"} for t in "DCBA"]
QUOTE = {"file": "src/a.ts", "text": "x"}


def crit(cid, q="q?"):
    area, angle, _ = cid.split(".")
    return {"id": cid, "area": area, "angle": angle, "question": q, "labels": LABELS, "checks": CHECKS}


MAP = {
    "repo": "demo",
    "scorers": [health.scorer("gemini", "a"), health.scorer("claude", "b")],
    "exclude": ["README.md", "docs/health/**"],
    "areas": [{"key": "core", "kinds": ["server"], "grows": True, "scope": ["src/**"]}, {"key": "repo", "kinds": [], "scope": []}],
    "criteria": [crit("core.scale.reads"), crit("core.server.contracts"), crit("core.simplicity.flags"), crit("repo.gating.check")],
}
FILES = ["src/a.ts", "README.md"]


def g(cid, grade):
    """A raw row whose clause answers make `grade` (None leaves D unanswered)."""
    ans = {t: True for t in "dcba"}
    if grade is None:
        ans["d"] = None
    elif grade != "A":
        ans["dcba"["EDCB".index(grade)]] = False
    return {"id": cid, "checks": ans, "quotes": {k: QUOTE for k, v in ans.items() if v is False}, "why": "w", "fix": "", "files": []}


class CheckTest(unittest.TestCase):
    def test_valid_map(self):
        self.assertEqual(health.check(MAP, FILES), ([], []))

    def test_map_chosen_pair_and_invalid_names_or_providers(self):
        m=json.loads(json.dumps(MAP))
        m["scorers"]=[health.scorer("gemini","a"),health.scorer("openai","b")]
        self.assertEqual(health.check(m,FILES),([],[]))
        self.assertEqual(health.suggest({},m)["scorers"],m["scorers"])
        m["scorers"]=[health.scorer("claude","a"),health.scorer("claude","b")]
        self.assertIn("two different providers",";".join(health.check(m,FILES)[0]))
        m["scorers"][1]["family"]="unknown"
        self.assertIn("unknown name 'unknown'",";".join(health.check(m,FILES)[0]))
        m["scorers"]=[health.scorer("claude","a"),health.scorer("openai","b")]
        m["scorers"][1]["target"]["options"]={"reasoningEffort":"high"}
        self.assertIn("configured target",";".join(health.check(m,FILES)[0]))

    def test_retired_scorer_switch_must_be_dropped(self):
        m=json.loads(json.dumps(MAP));m["scorers"][0]["coverage"]=False
        self.assertIn("drop coverage",";".join(health.check(m,FILES)[0]))

    def test_rules(self):
        bad = json.loads(json.dumps(MAP))
        bad["repo"] = "../bad"
        bad["scorers"][1]["slot"] = "c"
        bad["areas"][0]["grows"] = False
        bad["criteria"].append(crit("core.frontend.tokens"))
        bad["criteria"].append({**crit("core.reuse.x"), "labels": {"A": "a"}})
        bad["criteria"].append({**crit("core.reuse.y"), "checks": CHECKS[:2]})
        bad["criteria"].append({**crit("core.reuse.z"), "checks": CHECKS + [{"id": "v", "grade": "B", "ask": "Do some files do it?"}]})
        bad["areas"][0]["owns"] = ["ledger"]
        bad["areas"][1]["owns"] = ["ledger"]
        bad["hubs"] = "docs/glossary.md"
        bad["criteria"][0]["measured"] = None
        err_list, drift_list = health.check(bad, FILES + ["lib/x.ts"])
        errs, drift = "\n".join(err_list), "\n".join(drift_list)
        for want in ("repo: need", "slots a and b", "only on areas marked grows", "not one of core's kinds", "labels A-E",
                     "checks: 3-6", "core.reuse.z.v: vague word 'some'",
                     "owns 'ledger'", "hubs: a list of globs", "measured needs a command"):
            self.assertIn(want, errs)
        self.assertIn("uncovered: lib/x.ts", drift)
        bad2 = json.loads(json.dumps(MAP))
        bad2["areas"][0]["owns"] = "not-a-list"
        bad2["areas"][1]["owns"] = [{"bad": 1}]
        bad2["hubs"] = None
        bad2["criteria"][0]["measured"] = {"command": "  ", "max": {"A": False, "B": True, "C": 2, "D": 3, "E": 4}}
        bad2["areas"].append({"key": "drift", "kinds": [], "scope": []})  # area named "drift" stays in errs, never drift
        errs2_list, drift2_list = health.check(bad2, FILES)
        errs2 = "\n".join(errs2_list)
        for want in ("owns must be a list", "owns {'bad': 1}", "measured needs a command", "drift: empty scope"):
            self.assertIn(want, errs2)
        self.assertNotIn("hubs:", errs2)
        self.assertEqual(drift2_list, [])


class RunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        health.apply_config(override=health.DEFAULT_CONFIG)
        health.RUNS = Path(self.tmp.name)
        self.status = {"anthropic": {"remainingPercent": 50.0}, "google": {"remainingPercent": 40.0}}
        self.repo = Path(self.tmp.name) / "repo"
        (self.repo / "src/queue").mkdir(parents=True)
        (self.repo / "src/queue/retry.ts").write_text("x\n" * 300)
        (self.repo / "src/queue/jobs.ts").write_text("x\n" * 100)
        (self.repo / "src/a.ts").write_text("x\n")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        subprocess.run(["git", "-C", str(self.repo), "add", "."], check=True)
        self.status_calls = []
        mock.patch.object(health, "_status", lambda no_cache=False: (self.status_calls.append(no_cache), self.status)[1]).start()
        self.addCleanup(mock.patch.stopall)

    def tearDown(self):
        self.tmp.cleanup()

    def run_with(self, name, grades_a, grades_b, wheels=None, meta=None, files=None, m=MAP, rule=None):
        """A merged run; `rule` (True confirms, False refutes) rules on every claim first."""
        run = health.RUNS / "demo" / name
        (run / "raw").mkdir(parents=True)
        (run / "map.json").write_text(json.dumps(m))
        (run / "run.json").write_text(json.dumps({"slug": "demo", "repo": str(self.repo), "startedAt": "2026-12-10T00:00:00", "sha": "abc",
                                                  "quota": {"before": {"anthropic": 70.0, "google": 60.0}}, **(meta or {})}))
        for slot, grades in (("a", grades_a), ("b", grades_b)):
            for area in ("core", "repo"):
                rows = [{**g(c, x), "files": (files or {}).get(c, [])} for c, x in grades.items() if c.startswith(area)]
                if rows:
                    raw = {"area": area, "grades": rows, **({"wheels": wheels[slot]} if wheels and area == "core" else {})}
                    (run / "raw" / f"{area}.{slot}.json").write_text(json.dumps(raw))
        if rule is not None:
            (run / "check").mkdir(exist_ok=True)
            for s in "ab":
                (run / "check" / f"{s}.0.json").write_text(json.dumps({"answers": [
                    {"claim": c["claim"], "true": rule, "quote": QUOTE} for c in health.claims(run, s)]}))
        return run, health.merge(run)

    def test_single_grade_stands_only_at_c_or_lower_and_skipped_areas_drop_out(self):
        m = json.loads(json.dumps(MAP))
        m["scorers"][0]["target"] = {"model": "opus"}
        m["scorers"][1]["target"] = {"model": "gemini-pro"}
        a = {"core.scale.reads": "D", "core.server.contracts": "B"}
        _, (board, failed) = self.run_with("r1", a, {}, meta={"chosen": ["core.scale", "core.server"]}, m=m, rule=True)
        self.assertEqual(len(failed), 1)  # b's file is missing: a's falses still need b's checker
        by = {c["id"]: c for c in board["criteria"]}
        self.assertEqual((by["core.scale.reads"]["grade"], by["core.server.contracts"]["grade"]), ("D", None))
        self.assertTrue(health._single(by["core.scale.reads"]))
        self.assertFalse(health._single(by["core.server.contracts"]))  # rejected lone pass is not a one-scorer grade
        self.assertNotIn("repo.gating.check", by)
        self.assertEqual(board["skipped"], ["core.simplicity", "repo"])  # partial area lists cell; wholly skipped lists area
        md, page = health.render_md(board, ""), health.render_html(board, "")
        self.assertIn("`core.scale.reads` (one scorer)", md)
        self.assertNotIn("`core.server.contracts` (one scorer)", md)
        self.assertIn("Skipped, never scored: core.simplicity, repo.", md)
        self.assertLess(page.index("Skipped (never scored): core.simplicity, repo."), page.index('class="area"'))
        with mock.patch("builtins.print") as out:
            health.main(["state", "demo", "core.scale.reads"])
        self.assertIn("opus (one scorer)", out.call_args[0][0])
        self.assertNotIn("gemini-pro", out.call_args[0][0])
        # Skipping every counted criterion never reports done=True on 0 of 0
        with mock.patch.object(health, "RUNS", health.RUNS / "simp"):
            _, (simp_only, _) = self.run_with("r3", {"core.simplicity.flags": "B"}, {"core.simplicity.flags": "B"},
                                              meta={"chosen": ["core.simplicity"]}, m=m)
        self.assertEqual(simp_only["done"], {"passing": 0, "counted": 0, "done": False})

    def test_render_md_shows_both_whys_only_when_disputed(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "C", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        b = {"core.scale.reads": "D", "core.server.contracts": "D", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        run, _ = self.run_with("r-md", a, b, rule=True)
        for slot, tag in (("a", "reason-a"), ("b", "reason-b")):
            p = run / "raw" / f"core.{slot}.json"
            raw = json.loads(p.read_text())
            for row in raw["grades"]:
                row["why"] = f"{tag}-{row['id']}"
            p.write_text(json.dumps(raw))
        board, _ = health.merge(run)
        md = health.render_md(board, "")
        self.assertIn("reason-a-core.scale.reads", md)  # disputed: both whys shown
        self.assertIn("reason-b-core.scale.reads", md)
        self.assertNotIn("reason-a-core.server.contracts", md)  # settled (C vs D): only standing scorer D shown
        self.assertIn("reason-b-core.server.contracts", md)

    def test_batches_join_only_within_one_area(self):
        crit = [{"id": i, "area": ar, "counted": True, "grade": "C", "a": {"rows": [{"file": "src/shared.ts", "verdict": "problem"}]}, "b": None}
                for i, ar in (("x.s.1", "x"), ("x.s.2", "x"), ("y.s.1", "y"), ("repo.g.1", "repo"), ("repo.g.2", "repo"))]
        self.assertEqual(sorted(len(b["criteria"]) for b in health.batches(crit, [])), [1, 1, 1, 2])

    def test_renamed_criterion_keeps_its_trend_through_from(self):
        a = {"core.scale.reads": "D", "core.server.contracts": "A", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        self.run_with("r1", a, a)
        m = json.loads(json.dumps(MAP))
        c = next(c for c in m["criteria"] if c["id"] == "core.scale.reads")
        c.update(id="core.scale.bounded", **{"from": ["core.scale.reads", "core.server.contracts"]})
        # Unchosen cell with `from` never carries an old reading as its grade
        _, (partial, _) = self.run_with("r1b", {"repo.gating.check": "B"}, {"repo.gating.check": "B"}, meta={"chosen": ["repo.gating"]}, m=m)
        by_p = {x["id"]: x for x in partial["criteria"]}
        self.assertNotIn("core.scale.bounded", by_p)  # never scored and not chosen: skipped, not shown
        self.assertEqual(partial["skipped"], ["core.scale"])  # core has carried cells; only core.scale is skipped
        # First scored run continues trend from the worst of `from`
        b = {**{k: v for k, v in a.items() if k != "core.scale.reads"}, "core.scale.bounded": "B"}
        _, (board, _) = self.run_with("r2", b, b, m=m)
        by = {x["id"]: x for x in board["criteria"]}
        self.assertEqual((by["core.scale.bounded"]["previous"], by["core.scale.bounded"]["trend"]), ("D", "better"))
        # Rewording later with lingering `from` starts fresh instead of reviving the retired id
        c["question"] = "reworded?"
        _, (board3, _) = self.run_with("r3", {**b, "core.scale.bounded": "C"}, {**b, "core.scale.bounded": "C"}, m=m)
        by3 = {x["id"]: x for x in board3["criteria"]}
        self.assertEqual((by3["core.scale.bounded"]["previous"], by3["core.scale.bounded"]["trend"]), (None, "new"))
        # Validation rejects non-list or blank `from` entries
        self.assertIn("from must list", "\n".join(health.check({**m, "criteria": [{**c, "from": "x"}]}, [])[0]))
        self.assertIn("from must list", "\n".join(health.check({**m, "criteria": [{**c, "from": ["  "]}]}, [])[0]))
        # `state` hides retired criteria not in the latest run's map
        with mock.patch("builtins.print") as out:
            health.main(["state", "demo"])
        printed = "\n".join(call[0][0] for call in out.call_args_list)
        self.assertIn("core.scale.bounded", printed)
        self.assertNotIn("core.scale.reads", printed)
        self.assertIn("(1 retired criteria, not in the latest map, hidden)", printed)

    def test_lower_grade_wins_disputes_rollups_done(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "A", "core.simplicity.flags": "E", "repo.gating.check": "B"}
        b = {"core.scale.reads": "D", "core.server.contracts": "B", "core.simplicity.flags": "E", "repo.gating.check": None}
        _, (board, failed) = self.run_with("r1", a, b, rule=True)  # every lone false confirmed
        self.assertEqual(failed, [])
        by = {c["id"]: c for c in board["criteria"]}
        self.assertEqual(by["core.scale.reads"]["grade"], "D")
        self.assertTrue(by["core.scale.reads"]["disputed"])
        self.assertFalse(by["core.server.contracts"]["disputed"])
        self.assertIsNone(by["repo.gating.check"]["grade"])  # b's unknown D clause: a's lone yes is no proof of a pass
        self.assertEqual(board["areas"], {"core": "D", "repo": None})  # simplicity E is not counted
        self.assertEqual(board["done"], {"passing": 1, "counted": 3, "done": False})
        self.assertEqual(board["wheelsTodo"], 0)

    def test_partial_run_carries_other_areas_and_counts_moves(self):
        a = {"core.scale.reads": "D", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "D"}
        self.run_with("r1", a, a)
        self.run_with("r2", {**a, "core.scale.reads": "C"}, {**a, "core.scale.reads": "C"})
        _, (board, failed) = self.run_with("r3", {"repo.gating.check": "B"}, {"repo.gating.check": "B"}, meta={"chosen": ["repo.gating"]})
        self.assertEqual(failed, [])
        by = {c["id"]: c for c in board["criteria"]}
        self.assertEqual((by["core.scale.reads"]["grade"], by["core.scale.reads"]["carried"], by["core.scale.reads"]["previous"]),
                         ("C", "2026-12-10T00:00:00", "C"))
        self.assertEqual(by["repo.gating.check"]["trend"], "better")
        self.assertEqual((board["moves"]["better"], board["moves"]["carried"], board["moves"]["passingBefore"]), (1, 3, 1))
        md, page = health.render_md(board, ""), health.render_html(board, "")
        self.assertIn("Since 2026-12-10: 1 better, 3 carried; passing 1 to 2.", md)
        self.assertNotIn(", was D", md)
        self.assertIn('<span class="flag">Reused from 2026-12-10</span>', page)
        _, (board_empty, failed_empty) = self.run_with("r4", {}, {}, meta={"chosen": []})
        self.assertEqual(failed_empty, [])
        self.assertEqual(board_empty["moves"]["carried"], 4)

    def test_select_by_area_angle_or_cell_with_skip(self):
        self.assertEqual(health.select(MAP, ["scale", "repo.gating"], [])[0], ["core.scale", "repo.gating"])
        self.assertEqual(health.select(MAP, ["core"], ["core.server"])[0], ["core.scale", "core.simplicity"])
        self.assertEqual(health.select(MAP, [], ["core"])[0], ["repo.gating"])
        self.assertEqual(health.select(MAP, ["nope"], [])[1], ["nope"])

    def test_start_paths_force_in_areas_and_record_focus(self):
        (self.repo / "docs/health").mkdir(parents=True)
        (self.repo / "docs/health/map.json").write_text(json.dumps({**MAP, "repo": "demo"}))
        subprocess.run(["git", "-C", str(self.repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(self.repo), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "one"], check=True)
        with mock.patch.object(health, "check", lambda m, f, ignore=(): ([], [])), mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start", str(self.repo), "--paths", "src/queue/", "--skip", "simplicity"]), 0)
            run = Path(out.call_args[0][0])
            meta = json.loads((run / "run.json").read_text())
            self.assertEqual((meta["chosen"], meta["focus"]), (["core.scale", "core.server"], ["src/queue/"]))
            self.assertEqual(health.main(["start", str(self.repo), "--paths", "nowhere/"]), 1)
            (run / "scoreboard.json").write_text("{}")  # a baseline: later starts default to --since last
            self.assertEqual(health.main(["start", str(self.repo), "--paths", "src/queue/", "--skip", "simplicity", "--force"]), 0)
            meta = json.loads((Path(out.call_args[0][0]) / "run.json").read_text())
            self.assertEqual(meta["chosen"], ["core.scale", "core.server"])

    def test_readings_append_with_metadata_and_state_is_the_latest(self):
        a = {"core.scale.reads": "D", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "C"}
        run, _ = self.run_with("r1", a, a)
        health.merge(run)  # a re-merge replaces its own readings, never duplicates
        self.run_with("r2", {"repo.gating.check": "B"}, {"repo.gating.check": "B"}, meta={"chosen": ["repo.gating"]})
        logged = health.readings("demo")
        self.assertEqual(len(logged), 5)
        state = health.latest("demo")
        self.assertEqual((state["repo.gating.check"]["grade"], state["repo.gating.check"]["run"]), ("B", "r2"))
        self.assertEqual(state["core.scale.reads"]["run"], "r1")
        self.assertNotIn("worktree", state["core.scale.reads"])
        with mock.patch("builtins.print") as out:
            health.main(["state", "demo", "repo"])
        self.assertIn("B  repo.gating.check", out.call_args[0][0])

    def test_conventions_grouped_by_kind_and_ignored_paths_never_flagged(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        flags = {"a": [{"what": "retry loop", "paths": ["src/queue/"]}], "b": []}
        run, _ = self.run_with("r1", a, a, wheels=flags, meta={"ignore": ["src/queue/**"]})
        self.assertEqual(json.loads((run / "wheels-todo.json").read_text()), [])
        raw = json.loads((run / "raw" / "core.a.json").read_text())
        raw["conventions"] = [{"topic": "naming", "rule": "kebab-case files", "examples": "src/a.ts"}, {"no": "rule"}]
        (run / "raw" / "core.a.json").write_text(json.dumps(raw))
        health.merge(run)
        with mock.patch("builtins.print") as out:
            health.main(["conventions", str(run)])
        printed = [c[0][0] for c in out.call_args_list]
        self.assertEqual(printed, ["## server", "- core (a) naming: kebab-case files e.g. src/a.ts"])

    def test_measured_criterion_graded_by_code_from_its_count(self):
        m = json.loads(json.dumps(MAP))
        m["criteria"][0]["measured"] = {"command": "echo 4", "max": {"A": 0, "B": 2, "C": 5, "D": 10, "E": 20}}
        self.assertEqual(health.check(m, FILES), ([], []))
        counts = health.measure(self.repo, m["criteria"])
        self.assertEqual(counts["core.scale.reads"]["count"], 4)
        a = {"core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        _, (board, failed) = self.run_with("r1", a, a, meta={"measured": counts}, m=m)
        self.assertEqual(failed, [])
        self.assertEqual({c["id"]: c for c in board["criteria"]}["core.scale.reads"]["grade"], "C")
        self.assertEqual(health.measured_grade(m["criteria"][0], 99), "E")  # no F: above E's max is still E
        old_hash = health.chash(m["criteria"][0])
        m["criteria"][0]["measured"]["max"]["C"] = 6
        self.assertNotEqual(health.chash(m["criteria"][0]), old_hash)
        m["criteria"][0]["measured"]["command"] = "echo nope"
        bad_counts = health.measure(self.repo, m["criteria"])
        self.assertEqual(bad_counts["core.scale.reads"], {"count": None, "error": "no integer in stdout"})
        _, (bad_board, _) = self.run_with("r2", a, a, meta={"measured": bad_counts}, m=m)
        self.assertIn("Counted ? with `echo nope` no integer in stdout", health.render_md(bad_board, ""))
        self.assertNotIn("Counted None", health.render_html(bad_board, ""))
        m["criteria"][0]["measured"]["max"]["B"] = 9
        self.assertIn("ascending integer max", "\n".join(health.check(m, FILES)[0]))

    def test_fix_batches_join_on_shared_files_but_never_on_hubs(self):
        a = {"core.scale.reads": "D", "core.server.contracts": "C", "core.simplicity.flags": "E", "repo.gating.check": "E"}
        files = {"core.scale.reads": ["src/a.ts", "docs/glossary.md", ""], "core.server.contracts": ["src/a.ts"],
                 "repo.gating.check": ["docs/glossary.md", ""], "core.simplicity.flags": ["src/a.ts"]}
        m = {**MAP, "hubs": ["docs/glossary.md"]}
        _, (board, _) = self.run_with("r1", a, a, files=files, m=m)
        for c in board["criteria"]:
            for slot in "ab":
                if c.get(slot):
                    c[slot]["rows"] = [{"file": f, "verdict": "problem"} for f in files.get(c["id"], []) if f]
        board["batches"] = health.batches(board["criteria"], m["hubs"])
        self.assertEqual([b["criteria"] for b in board["batches"]],
                         [["repo.gating.check"], ["core.scale.reads", "core.server.contracts"]])  # simplicity never counted

    def test_missing_raw_leaves_area_unassessed(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "A", "core.simplicity.flags": "B"}
        _, (board, failed) = self.run_with("r1", a, a)
        self.assertEqual(sorted(f.split(":")[0] for f in failed), ["repo.a.json", "repo.b.json"])
        self.assertIsNone(board["areas"]["repo"])
        self.assertEqual(board["areas"]["core"], "B")

    def test_trend_streak_and_reworded_criterion(self):
        a = {"core.scale.reads": "A", "core.server.contracts": "C", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        b = {**a, "core.scale.reads": "C"}
        self.run_with("r1", a, b)
        _, (board, _) = self.run_with("r2", {**a, "core.server.contracts": "B"}, {**b, "core.server.contracts": "B"})
        by = {c["id"]: c for c in board["criteria"]}
        self.assertTrue(by["core.scale.reads"]["anchorsUnclear"])
        self.assertEqual((by["core.server.contracts"]["trend"], by["core.server.contracts"]["previous"]), ("better", "C"))
        MAP["criteria"][1]["question"] = "reworded?"
        try:
            _, (board, _) = self.run_with("r3", a, b)
        finally:
            MAP["criteria"][1]["question"] = "q?"
        self.assertEqual({c["id"]: c for c in board["criteria"]}["core.server.contracts"]["trend"], "new")

    def test_preflight_needs_last_run_spend_scaled_by_areas(self):
        prev = {"scoreAreas": ["a", "b"], "quota": {"before": {"anthropic": 80.0}, "after": {"anthropic": 50.0}}}
        status = {"anthropic": {"remainingPercent": 25.0}, "google": {"remainingPercent": 1.0, "blocked": False}}
        short = health.preflight(MAP, status, prev, "anthropic", 2)
        self.assertEqual(len(short), 1)
        self.assertIn("needs 30%", short[0])
        self.assertEqual(health.preflight(MAP, status, prev, "anthropic", 1), [])  # half the areas: 15%
        self.assertEqual(health.preflight(MAP, status, None, "anthropic", 2), [])  # no history: any quota left
        self.assertEqual(health.preflight(MAP, {}, prev, "anthropic", 2), [])  # no quota hook configured
        status["google"]["blocked"] = True
        self.assertIn("5-hour", "\n".join(health.preflight(MAP, status, None, "anthropic", 2)))

    def test_valid_rejects_bad_answers_and_types_and_renders_null_without_evidence(self):
        cs = [crit("repo.gating.check")]
        ok = g("repo.gating.check", "C")
        for bad in (
            {**ok, "checks": {"d": True}},  # not every clause answered
            {**ok, "checks": {**ok["checks"], "a": "yes"}},
            {**ok, "quotes": {}},  # a false without its quote
            {**ok, "why": None},
            {**ok, "files": "src/a.ts"},
            {**ok, "quotes": [QUOTE]},
        ):
            self.assertIsNotNone(health._valid({"area": "repo", "grades": [bad]}, "repo", cs))
        self.assertIn("defect", health._valid({"area": "repo", "grades": [ok], "defects": [{"criterion": "nope"}]}, "repo", cs))
        ok = {**g("repo.gating.check", None), "why": "could not trace"}
        self.assertIsNone(health._valid({"area": "repo", "grades": [ok]}, "repo", cs))
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B"}
        run, _ = self.run_with("r-null", a, a)
        for slot in ("a", "b"):
            (run / "raw" / f"repo.{slot}.json").write_text(json.dumps({"area": "repo", "grades": [ok]}))
        board, failed = health.merge(run)
        self.assertEqual(failed, [])
        self.assertIn("could not trace", health.render_md(board, ""))
        self.assertIn("could not trace", health.render_html(board, ""))

    def test_brief_gives_one_area_its_chosen_scored_criteria(self):
        m = json.loads(json.dumps(MAP))
        m["criteria"][0]["measured"] = {"command": "echo 0", "max": {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}}
        run, _ = self.run_with("r-brief", {}, {}, meta={"chosen": ["core.scale", "core.server", "core.simplicity"], "ignore": ["x/**"]}, m=m)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["brief", str(run), "core", "a"]), 0)
            b = json.loads(out.call_args[0][0])
            self.assertEqual([c["id"] for c in b["criteria"]], ["core.server.contracts", "core.simplicity.flags"])
            self.assertEqual((b["area"]["key"], b["ignore"], len(b["areas"])), ("core", ["x/**"], len(m["areas"])))
            self.assertEqual(health.main(["brief", str(run), "repo", "a"]), 1)  # not chosen in this run

    def test_ladder_and_quotes(self):
        ks = CHECKS + [{"id": "b2", "grade": "B", "ask": "q"}]
        self.assertEqual(health.ladder(ks, {"d": True, "c": True, "b": True, "b2": True, "a": True}), "A")
        self.assertEqual(health.ladder(ks, {"d": True, "c": True, "b": True, "b2": False, "a": True}), "C")
        self.assertEqual(health.ladder(ks, {"d": False, "c": None}), "E")  # a false below an unknown decides
        self.assertIsNone(health.ladder(ks, {"d": True, "c": None, "b": False}))
        (self.repo / "src/q.ts").write_text("x\n}\n\n  const  x =\n    retry(3);\n")
        self.assertEqual(health.quoted(self.repo, {"file": "src/q.ts", "text": "const x = retry(3);"}), 4)  # not the earlier "x" or "}"
        self.assertIsNone(health.quoted(self.repo, {"file": "src/q.ts", "text": "retry(4)"}))
        (self.repo.parent / "outside.ts").write_text("one\n")
        self.assertIsNone(health.quoted(self.repo, {"file": "../outside.ts", "text": "one"}))  # stays inside the code

    def test_every_lone_no_is_ruled_on_and_a_defect_is_a_badge(self):
        a = {"core.scale.reads": "A", "core.server.contracts": "A", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        b = {"core.scale.reads": "D", "core.server.contracts": "D", "core.simplicity.flags": "B", "repo.gating.check": "C"}
        run, _ = self.run_with("r-x", a, b)
        raw = json.loads((run / "raw" / "core.b.json").read_text())
        raw["defects"] = [{"criterion": "core.simplicity.flags", "harm": "h", "file": "src/a.ts", "text": "x"}]
        (run / "raw" / "core.b.json").write_text(json.dumps(raw))
        # every false only one scorer gave, not just 2+ letter gaps (gating is B vs C); a false both gave is no claim
        self.assertEqual({c["claim"] for c in health.claims(run, "a")},
                         {"core.scale.reads|c|b", "core.server.contracts|c|b", "repo.gating.check|b|b", "core.simplicity.flags|defect0|b"})
        self.assertEqual([c["claim"] for c in health.claims(run, "b")], ["repo.gating.check|a|a"])
        (run / "check").mkdir()
        (run / "check" / "a.0.json").write_text(json.dumps({"answers": [
            {"claim": "core.scale.reads|c|b", "true": False, "quote": QUOTE},  # refuted: becomes true
            {"claim": "core.server.contracts|c|b", "true": None},  # can't tell: unknown, though a said yes
            {"claim": "repo.gating.check|b|b", "true": True, "quote": QUOTE},  # confirmed
            {"claim": "core.simplicity.flags|defect0|b", "true": True, "quote": QUOTE}]}))  # confirmed harm
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["raw", str(run), "check.a.0"]), 0)
        board, _ = health.merge(run)  # b's checker never ruled on repo.gating.check|a|a
        by = {c["id"]: c for c in board["criteria"]}
        self.assertEqual({i: c["grade"] for i, c in by.items()}, {"core.scale.reads": "A", "core.server.contracts": None,
                                                                  "core.simplicity.flags": "B", "repo.gating.check": "C"})
        self.assertEqual(by["repo.gating.check"]["checks"]["a"], None)  # unknown A clause: the earlier B failure decides
        self.assertTrue(by["core.simplicity.flags"]["defects"][0]["confirmed"])  # a badge, never a letter
        self.assertEqual(board["unruled"], ["core.server.contracts|c|b", "repo.gating.check|a|a"])
        md, page = health.render_md(board, ""), health.render_html(board, "")
        self.assertTrue(md.split("## Needs work")[1].split("\n- ")[1].startswith("**B** `core.simplicity.flags` (Confirmed issue"))
        self.assertIn("- Not checked by the other model: repo.gating.check|a|a", md)
        self.assertIn('<span class="flag">Confirmed issue, both models</span>', page)
        self.assertIn("Not checked by the other model: core.server.contracts|c|b", page)
        self.assertNotIn("gF", page)
        run2, _ = self.run_with("r-y", a, a)
        with mock.patch("builtins.print") as out:
            health.main(["compare", str(run), str(run2)])
        printed = [c[0][0] for c in out.call_args_list]
        self.assertIn("all: 3 criteria, 67% same, 100% within one, 0 swings of 2+, 1 unknown", printed)
        self.assertIn("clause flips: 3", printed)
        self.assertIn("  core.server.contracts|c: ? vs yes, flipped: b", printed)
        self.assertIn("  repo.gating.check|a: ? vs no, flipped: b", printed)

    def test_next_drives_every_stage_and_retries_only_what_failed(self):
        a = {"core.scale.reads": "A", "core.server.contracts": "A", "core.simplicity.flags": "B", "repo.gating.check": "C"}
        b = {"core.scale.reads": "D", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        run, _ = self.run_with("r-n", a, b, wheels={"a": [{"what": "retry loop", "paths": ["src/queue/"]}], "b": []},
                               meta={"scoreAreas": ["core", "repo"]})
        raws = {f.name: f.read_text() for f in (run / "raw").iterdir()}
        for f in [*(run / "raw").iterdir(), run / "scoreboard.json", run / "wheels-todo.json"]:
            f.unlink()
        (run / "check").mkdir()
        wheels = {"wheels": {"target": {"model": "gemini-2.5-pro"}}}
        nxt = lambda *keys: health.next_(run, list(keys))  # noqa: E731
        stages = lambda: json.loads((run / "run.json").read_text())["stages"]  # noqa: E731
        with mock.patch.object(health, "suggest", lambda st, m=None: wheels):
            self.assertEqual([t["key"] for t in nxt()], ["core.a", "core.b", "repo.a", "repo.b"])
            self.assertEqual((list(stages()), "end" in stages()["score"]), (["score"], False))
            self.assertEqual(nxt(), [])  # all in flight
            for name, text in raws.items():
                (run / "raw" / name).write_text(text)
            bad = json.loads(raws["core.b.json"])
            bad["grades"][0]["quotes"]["c"] = {"file": "src/a.ts", "text": "not there"}
            (run / "raw" / "core.b.json").write_text(json.dumps(bad))
            retry = nxt("core.a", "core.b", "repo.a", "repo.b")
            self.assertEqual([t["key"] for t in retry], ["core.b"])
            self.assertTrue(retry[0]["task"].startswith("[core.b] "))
            self.assertIn("Your file fails with: core.scale.reads.c: quote not found in src/a.ts", retry[0]["task"])
            self.assertEqual(nxt(), [])  # the retry is in flight
            (run / "raw" / "core.b.json").write_text(raws["core.b.json"])
            third = nxt("core.b")  # scores in: first merge, then the wheels check beside the checker batches
            self.assertEqual([(t["key"], t["role"]) for t in third], [("wheels", "research"), ("check.a.0", "review"), ("check.b.0", "review")])
            self.assertIn(f"health.py claims {run} a 0", third[1]["task"])
            self.assertTrue((run / "wheels-todo.json").exists())
            self.assertFalse((run / "scoreboard.json").exists())  # the one merge comes last, so no unruled readings
            self.assertEqual([r["run"] for r in health.readings("demo")], ["r-n"] * 4)  # only run_with's setup merge
            self.assertIn("end", stages()["score"])
            self.assertEqual(nxt(), [])
            answered = {"claim": "core.scale.reads|c|b", "true": True, "quote": QUOTE}
            (run / "check" / "a.0.json").write_text(json.dumps({"answers": [answered]}))
            retries = {t["key"]: t["task"] for t in nxt("check.a.0", "check.b.0")}
            self.assertEqual(sorted(retries), ["check.a.0", "check.b.0"])
            self.assertIn("core.server.contracts|a|b: missing", retries["check.a.0"])  # only the missing ruling
            self.assertNotIn("core.scale.reads|c|b", retries["check.a.0"])
            self.assertIn("FileNotFoundError", retries["check.b.0"])
            self.assertEqual(nxt("wheels"), [])  # the checker retries are still out
            done = nxt("check.a.0", "check.b.0")  # out of tries: the final merge records what nobody ruled on
        self.assertEqual(done, "done: 0 of 3 at B or better; 0 raw files failed; 3 claims unruled")
        self.assertTrue(all("start" in v and "end" in v for v in stages().values()))
        self.assertEqual(sorted(stages()), ["check", "score", "wheels"])

    def test_a_lone_yes_never_proves_a_pass_and_single_agrees_with_merge(self):
        m = json.loads(json.dumps(MAP))
        m["scorers"][0]["target"] = {"model": "opus"}
        a = {"core.scale.reads": "A", "core.server.contracts": "C", "core.simplicity.flags": "A", "repo.gating.check": "A"}
        b = {"core.scale.reads": "A", "core.server.contracts": None, "core.simplicity.flags": "C", "repo.gating.check": None}
        run, _ = self.run_with("r-l", a, b, m=m)
        raw = json.loads((run / "raw" / "core.b.json").read_text())  # b's D clause on flags: false with a quote not in the code
        row = next(r for r in raw["grades"] if r["id"] == "core.simplicity.flags")
        row["checks"]["d"], row["quotes"]["d"] = False, {"file": "src/a.ts", "text": "not there"}
        (run / "raw" / "core.b.json").write_text(json.dumps(raw))
        board, _ = health.merge(run)
        by = {c["id"]: c for c in board["criteria"]}
        # reads: both yes; contracts: a's lone C (b null on D) stands, one scorer; flags: b's voided no leaves a's lone yes
        # on D, so no pass (b's C clause is unruled too); gating: a's all-yes pass against b's null is not proof
        self.assertEqual({i: (c["grade"], health._single(c)) for i, c in by.items()},
                         {"core.scale.reads": ("A", False), "core.server.contracts": (None, False),
                          "core.simplicity.flags": (None, False), "repo.gating.check": (None, False)})
        (run / "check").mkdir()
        (run / "check" / "b.0.json").write_text(json.dumps({"answers": [
            {"claim": c["claim"], "true": True, "quote": QUOTE} for c in health.claims(run, "b")]}))
        board, _ = health.merge(run)
        by = {c["id"]: c for c in board["criteria"]}
        self.assertEqual((by["core.server.contracts"]["grade"], health._single(by["core.server.contracts"])), ("C", True))
        self.assertIn("`core.server.contracts` (one scorer)", health.render_md(board, ""))
        with mock.patch("builtins.print") as out:
            health.main(["state", "demo", "core.server.contracts"])
        self.assertIn("C  core.server.contracts", out.call_args[0][0])
        self.assertIn("opus (one scorer)", out.call_args[0][0])

    def test_carried_defects_legacy_f_and_rulings_without_true(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        run, _ = self.run_with("r1", a, a)
        raw = json.loads((run / "raw" / "core.b.json").read_text())
        raw["defects"] = [{"criterion": "core.scale.reads", "harm": "h", "file": "src/a.ts", "text": "x"}]
        (run / "raw" / "core.b.json").write_text(json.dumps(raw))
        claim = health.claims(run, "a")
        (run / "check").mkdir()
        (run / "check" / "a.0.json").write_text(json.dumps({"answers": [{"claim": claim[0]["claim"], "verdict": True}]}))
        self.assertEqual(len(health._check_errs(self.repo, run / "check" / "a.0.json", claim)), 1)  # no "true" key: not a null ruling
        (run / "check" / "a.0.json").write_text(json.dumps({"answers": [{"claim": claim[0]["claim"], "true": True, "quote": QUOTE}]}))
        health.merge(run)
        _, (board, _) = self.run_with("r2", {"repo.gating.check": "B"}, {"repo.gating.check": "B"}, meta={"chosen": ["repo.gating"]})
        carried = {c["id"]: c for c in board["criteria"]}["core.scale.reads"]
        self.assertEqual((carried["carried"], carried["defects"][0]["confirmed"]), ("2026-12-10T00:00:00", True))
        self.assertIn("Confirmed issue, both models", health.render_md(board, ""))
        log = health.RUNS / "demo" / "readings.jsonl"  # a reading from before F was retired: E with a badge, file untouched
        log.write_text(log.read_text() + json.dumps({"id": "core.server.contracts", "area": "core", "grade": "F", "run": "old"}) + "\n")
        old = health.latest("demo")["core.server.contracts"]
        self.assertEqual((old["grade"], old["defects"][0]["confirmed"]), ("E", True))
        self.assertIn('"grade": "F"', log.read_text())

    def test_pack_groups_claims_by_file_in_batches_of_40(self):
        cl = [{"claim": f"{f}{i:02}", "quote": {"file": f}} for f, n in (("a.ts", 30), ("b.ts", 20), ("c.ts", 50), ("d.ts", 5)) for i in range(n)]
        got = health.pack(cl)
        self.assertEqual([len(b) for b in got], [30, 20, 40, 15])  # c.ts alone is over 40: split; d.ts joins its tail
        self.assertEqual({c["quote"]["file"] for c in got[3]}, {"c.ts", "d.ts"})

    def test_raw_checks_one_scorer_file_against_the_code(self):
        m = json.loads(json.dumps(MAP))
        m["criteria"][0]["measured"] = {"command": "echo 0", "max": {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}}
        a = {"core.server.contracts": "B", "core.simplicity.flags": "B"}
        run, _ = self.run_with("r-raw", a, a, meta={"chosen": ["core.scale", "core.server", "core.simplicity"]}, m=m)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["raw", str(run), "core.a"]), 0)
            self.assertEqual(out.call_args[0][0], "ok")
            bad = {**g("core.server.contracts", "B"), "quotes": {"a": {"file": "src/a.ts", "text": "not in the file"}}, "files": ["gone.ts"]}
            (run / "raw" / "core.b.json").write_text(json.dumps({"area": "core", "grades": [bad, g("core.simplicity.flags", "B")]}))
            self.assertEqual(health.main(["raw", str(run), "core.b"]), 1)
            self.assertIn("core.server.contracts.a: quote not found", out.call_args[0][0])
            self.assertIn("file gone.ts does not exist", out.call_args[0][0])  # every problem, not the first
            (run / "raw" / "core.c.json").write_text((run / "raw" / "core.a.json").read_text())
            self.assertEqual(health.main(["raw", str(run), "core.c"]), 1)
            self.assertIn("unknown scored area, slot or batch", out.call_args[0][0])
            self.assertEqual(health.main(["raw", str(run), "core.a.json"]), 1)
            (run / "raw" / "repo.a.json").write_text(json.dumps({"area": "repo", "grades": []}))
            self.assertEqual(health.main(["raw", str(run), "repo.a"]), 1)  # not chosen in this run
            (run / "raw" / "core.a.json").unlink()
            self.assertEqual(health.main(["raw", str(run), "core.a"]), 1)
            self.assertEqual(out.call_args[0][0], "FileNotFoundError")
            self.assertEqual(health.main(["raw", str(run), "core"]), 2)

    def test_wheel_flags_merge_by_shared_file_count_lines_and_skip_checked(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        flags = {"a": [{"what": "retry loop", "paths": ["src/queue/retry.ts"]}, "junk"],
                 "b": [{"what": "job queue", "paths": ["src/queue/"]}, {"what": "x", "paths": ["nope/"]}]}
        run, (board, failed) = self.run_with("r1", a, a, wheels=flags)
        self.assertEqual(failed, [])
        todo = json.loads((run / "wheels-todo.json").read_text())
        self.assertEqual([(c["files"], c["lines"]) for c in todo], [(["src/queue/jobs.ts", "src/queue/retry.ts"], 400)])
        (run / "wheels-checked.json").write_text(json.dumps([
            {**todo[0], "verdict": "replace", "library": "BullMQ", "linesDeleted": "~350"},
            {"files": "not-a-list", "verdict": "replace", "linesDeleted": 999},
        ]))
        self.assertEqual(health.standing("demo", str(self.repo))[0]["library"], "BullMQ")
        run2, _ = self.run_with("r2", a, a, wheels={"a": True, "b": flags["b"]})
        self.assertEqual(json.loads((run2 / "wheels-todo.json").read_text()), [])  # already checked, not grown; bad wheels dropped
        (self.repo / "src/queue/retry.ts").write_text("x\n" * 600)
        run3, _ = self.run_with("r3", a, a, wheels=flags)
        self.assertEqual(len(json.loads((run3 / "wheels-todo.json").read_text())), 1)  # grown past 25%

    def test_preview_never_enters_the_history_and_suggest_prints_the_orchestrator(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "C", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        self.run_with("r-pre", a, a, meta={"preview": True, "ref": "fix"})
        self.assertEqual(health.readings("demo"), [])
        broad = {"bucket": "anthropic", "target": {"model": "claude-opus-4-6"}}
        inc = {"bucket": "anthropic", "target": {"model": "claude-haiku-4-5"}}
        with mock.patch.object(health, "suggest", lambda st, m=None: {"orchestratorBroad": broad, "orchestratorIncremental": inc}), mock.patch("builtins.print") as out:
            health.main(["suggest", "/r", "--only", "relay"])
            o = json.loads(out.call_args[0][0])["orchestrator"]
            self.assertEqual(o["target"]["model"], "claude-haiku-4-5")
            self.assertIn("start options: --only relay; broad: no)", o["task"])
            health.main(["suggest", "/r", "--only", "relay", "--broad", "yes"])
            self.assertEqual(json.loads(out.call_args[0][0])["orchestrator"]["target"], broad["target"])

    def test_start_snapshots_a_commit_locks_and_previews_a_ref(self):
        (self.repo / "docs/health").mkdir(parents=True)
        (self.repo / "docs/health/map.json").write_text(json.dumps(MAP))
        git = ["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@t"]
        with mock.patch.object(health, "check", lambda m, f, ignore=(): ([], [])), mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start", str(self.repo)]), 1)  # nothing committed: no map to snapshot
        subprocess.run(git + ["add", "."], check=True)
        subprocess.run(git + ["commit", "-qm", "map"], check=True)
        (self.repo / "src/a.ts").write_text("uncommitted\n")  # never scored: the snapshot is the commit
        with mock.patch.object(health, "check", lambda m, f, ignore=(): ([], [])), mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start", str(self.repo)]), 0)
            run = Path(out.call_args[0][0])
            meta = json.loads((run / "run.json").read_text())
            self.assertEqual(run.parent.name, "demo")  # map's repo slug, not the checkout dir name ("repo")
            self.assertEqual(((run / "src/src/a.ts").read_text(), meta["preview"], "dirty" in meta), ("x\n", False, False))
            self.assertEqual(health.main(["start", str(self.repo)]), 1)  # one run at a time
            self.assertIn("still going", out.call_args[0][0])
            self.assertEqual(health.main(["start", str(self.repo), "--ref", "HEAD"]), 0)  # a preview has its own lock
            pre = Path(out.call_args[0][0])
            self.assertEqual((pre.parent.name, json.loads((pre / "run.json").read_text())["mapFromRef"]), ("previews", False))
            (run / "map.json").write_text("{}")
            self.assertIn("map.json changed", health.merge(run)[1][0])
            self.assertEqual(health.main(["tasks", str(pre)]), 0)
            self.assertEqual(json.loads(out.call_args[0][0])["runner"]["target"]["model"], "claude-haiku-4-5")
            self.assertEqual(health.main(["next", str(pre)]), 0)
            todo = json.loads(out.call_args[0][0])
            self.assertEqual([t["key"] for t in todo], ["core.a", "core.b", "repo.a", "repo.b"])
            self.assertIn(f"Repo: {pre / 'src'}.", todo[0]["task"])
        self.assertIn(True, self.status_calls)

    def test_drift_refuses_start_and_ignore_exempts_uncovered_files(self):
        m = json.loads(json.dumps(MAP))
        m["exclude"] = ["docs/**"]
        m["areas"][0]["scope"] = ["src/**", "gone/**"]
        (self.repo / "docs/health").mkdir(parents=True)
        (self.repo / "docs/health/map.json").write_text(json.dumps(m))
        (self.repo / "extra.ts").write_text("x\n")
        subprocess.run(["git", "-C", str(self.repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "drift"], check=True)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["check", str(self.repo)]), 1)
        chk = out.call_args[0][0]
        self.assertIn("core: scope gone/** matches no tracked file", chk)
        self.assertIn("uncovered: extra.ts", chk)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start", str(self.repo)]), 1)
        message=out.call_args[0][0]
        self.assertIn("re-map first",message)
        self.assertIn("scope gone/** matches no tracked file",message)
        self.assertIn("uncovered: extra.ts",message)
        self.assertFalse((health.RUNS/"demo").exists())
        self.assertEqual(self.status_calls,[])  # refusal precedes quota, snapshot and commands
        drift=["core: scope gone/** matches no tracked file", "uncovered: extra.ts"]
        m["areas"][0]["scope"]=["src/**"]
        (self.repo/"docs/health/map.json").write_text(json.dumps(m))
        subprocess.run(["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t","commit","-qam","remove empty scope"],check=True)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start",str(self.repo)]),1)
            self.assertEqual(health.main(["start",str(self.repo),"--ignore","extra.ts"]),0)
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        _, (board, _) = self.run_with("r-drift", a, a, meta={"drift": drift})
        md, page = health.render_md(board, ""), health.render_html(board, "")
        self.assertIn("## Map drift", md)
        self.assertIn("- uncovered: extra.ts", md)
        self.assertIn("<h2>Map drift</h2>", page)
        self.assertIn("<li><code>uncovered: extra.ts</code></li>", page)

    def test_start_since_last_rescores_only_touched_areas(self):
        m = json.loads(json.dumps(MAP))
        m["areas"].append({"key": "other", "kinds": [], "scope": ["other/**"]})
        m["areas"].append({"key": "metrics", "kinds": [], "scope": ["src/**"]})
        m["criteria"].append(crit("other.structure.layout"))
        m["criteria"].append({**crit("metrics.gating.count"), "measured": {"command": "echo 0", "max": {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}}})
        git = ["git", "-C", str(self.repo), "-c", "user.email=t@t", "-c", "user.name=t"]
        (self.repo / "other").mkdir()
        (self.repo / "other/o.ts").write_text("v1\n")
        subprocess.run(git + ["add", "."], check=True)
        subprocess.run(git + ["commit", "-qm", "zero"], check=True)
        sha0 = subprocess.run(git + ["rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        (self.repo / "other/o.ts").write_text("v2\n")
        subprocess.run(git + ["commit", "-qam", "one"], check=True)
        sha = subprocess.run(git + ["rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        (health.RUNS / "demo" / "r0").mkdir(parents=True)
        (health.RUNS / "demo" / "r0" / "scoreboard.json").write_text(json.dumps({"sha": "a later partial run", "quota": {}}))
        # Include a retired `other` criterion at older `sha0` (before `other/o.ts` changed to v2): must NOT poison `--since last`
        (health.RUNS / "demo" / "readings.jsonl").write_text("".join(  # each area is compared from its own latest reading
            json.dumps({"id": c["id"], "area": c["area"], "hash": health.chash(c), "sha": sha, "run": "r0"}) + "\n" for c in m["criteria"]
        ) + json.dumps({"id": "other.structure.retired", "area": "other", "hash": "old", "sha": sha0, "run": "r-old"}) + "\n")
        (self.repo / "docs/health").mkdir(parents=True)
        (self.repo / "docs/health/map.json").write_text(json.dumps(m))
        (self.repo / "src/a.ts").write_text("changed\n")
        subprocess.run(git + ["add", "."], check=True)
        subprocess.run(git + ["commit", "-qm", "two"], check=True)
        with mock.patch.object(health, "check", lambda mp, f, ignore=(): ([], [])), mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start", str(self.repo), "anthropic", "--since", "last"]), 0)
            run = Path(out.call_args[0][0])
            self.assertEqual(json.loads((run / "run.json").read_text())["scoreAreas"], ["core", "other", "repo"])  # legacy readings lack settled clause proof, so cannot pin
            # A new/renamed criterion with no reading makes its area touched even with no file changes since `sha`
            m_new = json.loads(json.dumps(m))
            m_new["criteria"].append({**crit("other.structure.renamed"), "from": ["other.structure.retired"]})
            (self.repo / "docs/health/map.json").write_text(json.dumps(m_new))
            subprocess.run(git + ["commit", "-qam", "renamed"], check=True)
            with mock.patch.object(health, "RUNS", health.RUNS / "t2"):
                (health.RUNS / "demo").mkdir(parents=True)
                (health.RUNS / "demo" / "readings.jsonl").write_text((Path(self.tmp.name) / "demo" / "readings.jsonl").read_text())
                self.assertEqual(health.main(["start", str(self.repo), "anthropic", "--since", "last"]), 0)
                run2 = Path(out.call_args[0][0])
                self.assertEqual(json.loads((run2 / "run.json").read_text())["scoreAreas"], ["core", "other", "repo"])
            self.assertEqual(health.main(["start", str(self.repo), "anthropic", "--only", "typo"]), 1)
            self.assertEqual(health.main(["start", str(self.repo), "anthropic", "--area", "core"]), 2)

    def test_render_records_quota_after(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "B", "core.simplicity.flags": "B", "repo.gating.check": "B"}
        run, _ = self.run_with("r1", a, a)
        with mock.patch("builtins.print"):
            health.main(["render", str(run)])
        self.assertEqual(self.status_calls[-1], True)
        self.assertEqual(json.loads((run / "scoreboard.json").read_text())["quota"]["after"], {"anthropic": 50.0, "google": 40.0})
        self.assertTrue((run / "report.html").exists())

    def test_render_is_deterministic(self):
        a = {"core.scale.reads": "B", "core.server.contracts": "E", "core.simplicity.flags": "E", "repo.gating.check": "B"}
        _, (board, _) = self.run_with("r1", a, a)
        md, page = health.render_md(board, "## Gaps\n- one", "- wheel"), health.render_html(board, "## Gaps\n- one")
        self.assertEqual(md, health.render_md(board, "## Gaps\n- one", "- wheel"))
        self.assertIn("## Reinvented wheels\n\n- wheel", md)
        self.assertIn("| core | **E** |", md)
        self.assertIn('class="t big gE" href="#area-core">E<', page)
        self.assertIn("<li>one</li>", page)

    def test_clause_commands_crashes_malformed_lines_and_setup(self):
        c = json.loads(json.dumps(crit("core.server.contracts")))
        c["checks"][0]["measured"] = {"command": "printf 'src/a.ts:1: violation\\n'; exit 1"}
        c["checks"][1]["measured"] = {"command": "printf 'crashed\\n'; exit 2"}
        c["checks"][2]["probe"] = {"command": "printf 'src/a.ts-1-context\\n'"}
        c["checks"][3]["probe"] = {"command": "printf 'src/a.ts:1:x\\n'"}
        r = health.clause_results(self.repo, [c])[c["id"]]
        self.assertIs(r["d"]["answer"], False)
        self.assertIsNone(r["c"]["answer"])
        self.assertIn("exit 2", r["c"]["error"])
        self.assertIsNone(r["b"]["answer"])
        self.assertIn("malformed", r["b"]["error"])
        self.assertEqual(r["a"]["hits"][0]["id"], "3:src/a.ts:1")
        self.assertNotIn("answer", r["a"])
        for k in c["checks"]:
            k.pop("measured", None)
            k["probe"] = {"command": "test -f setup-ok && printf 'src/a.ts:1:x\\n'"}
        cache = {}
        with mock.patch.object(health, "_command", wraps=health._command) as command:
            results = health.clause_results(self.repo, [c], "touch setup-ok", cache)
        self.assertEqual(command.call_count, 2)  # one setup and one shared command
        self.assertEqual(len(cache), 1)
        self.assertTrue(all(len(r["hits"]) == 1 for r in results[c["id"]].values()))
        failed = health.clause_results(self.repo, [c], "exit 1")[c["id"]]
        self.assertTrue(all(r["answer"] is None and "setup failed" in r["error"] for r in failed.values()))
        with mock.patch.object(health, "_command", return_value={"exit": None, "stdout": "", "stderr": "exceeded 5s"}):
            self.assertIn("exceeded", health.clause_results(self.repo, [c])[c["id"]]["a"]["error"])

    def test_probe_limits_empty_output_and_hash(self):
        c = json.loads(json.dumps(crit("core.server.contracts")))
        before = health.chash(c)
        c["checks"][0]["probe"] = {"command": "printf ''"}
        c["checks"][1]["probe"] = {"command": "printf 'src/a.ts:1:x\\n%.0s' {1..61}"}
        # Portable shell loop, independent of shell brace expansion.
        c["checks"][1]["probe"]["command"] = "python3 -c \"print('src/a.ts:1:x\\\\n'*61, end='')\""
        r = health.clause_results(self.repo, [c])[c["id"]]
        self.assertIs(r["d"]["answer"], True)
        self.assertIsNone(r["c"]["answer"])
        self.assertIn("max 60", r["c"]["error"])
        self.assertEqual(before, health.chash(c))
        c["checks"][0]["ask"] = "A different property?"
        self.assertNotEqual(before, health.chash(c))

    def test_rows_enforced_at_raw_and_merge_and_tier1_needs_no_checker(self):
        m = json.loads(json.dumps(MAP))
        c = m["criteria"][1]
        c["checks"][0]["measured"] = {"command": "printf 'src/a.ts:1: violation\\n'; exit 1"}
        c["checks"][1]["probe"] = {"command": "printf 'src/a.ts:1:x\\n'"}
        results = health.clause_results(self.repo, [c])
        meta = {"chosen": ["core.server"], "scoreAreas": ["core"], "clauses": results}
        run, _ = self.run_with("tiered", {c["id"]:"E"}, {c["id"]:"E"}, m=m, meta=meta)
        rows = [{"file": f, "verdict":"fine"} for f in health.scope_files(m, meta, "core", self.repo)]
        hit = results[c["id"]]["c"]["hits"][0]
        rows += [{"file":"src/a.ts", "verdict":"problem", "clause":"c", "hit":hit["id"], "text":"x"}]
        raw = {"area":"core", "grades":[{"id":c["id"], "checks":{"d":False,"c":False,"b":True,"a":True}, "rows":rows,"why":"screened","fix":"repair"}]}
        for slot in "ab":
            (run/'raw'/f'core.{slot}.json').write_text(json.dumps(raw))
        self.assertEqual(health._raw_errs(run,"core","b",[c],self.repo), [])
        board, failed = health.merge(run)
        self.assertEqual(failed, [])
        self.assertEqual(board["criteria"][0]["checks"]["d"], False)
        self.assertEqual(health.claims(run,"a"), [])  # gate failure is deterministic, not a lone model no
        raw["grades"][0]["rows"][-1]["hit"] = "unknown"
        (run/'raw/core.b.json').write_text(json.dumps(raw))
        self.assertIn("unknown hit", ";".join(health._raw_errs(run,"core","b",[c],self.repo)))
        self.assertTrue(any("unknown hit" in e for e in health.merge(run)[1]))
        raw["grades"][0]["rows"] = rows[:-1]
        raw["grades"][0]["checks"]["c"] = True
        (run/'raw/core.b.json').write_text(json.dumps(raw))
        self.assertIn("missing hit", ";".join(health._raw_errs(run,"core","b",[c],self.repo)))
        raw["grades"][0]["rows"] = [rows[-1]]
        raw["grades"][0]["rows"][-1]["hit"] = hit["id"]
        raw["grades"][0]["checks"]["c"] = False
        (run/'raw/core.b.json').write_text(json.dumps(raw))
        self.assertIn("missing screened file", ";".join(health._raw_errs(run,"core","b",[c],self.repo)))
        (run/'raw/core.a.json').write_text(json.dumps(raw))
        self.assertIn("missing screened file", ";".join(health._raw_errs(run,"core","a",[c],self.repo)))
        # Carried tier-3 answers need no new file rows; the pending probe still needs its hit row.
        results[c["id"]]["a"]["answer"]=True
        results[c["id"]]["b"]["answer"]=True
        stored_meta=json.loads((run/"run.json").read_text());stored_meta["clauses"]=results
        (run/"run.json").write_text(json.dumps(stored_meta))
        self.assertEqual(health._raw_errs(run,"core","a",[c],self.repo), [])

    def test_start_stores_tiers_and_scope_files(self):
        m=json.loads(json.dumps(MAP)); m["setup"]="touch prepared"
        c=m["criteria"][1]
        c["checks"][0]["probe"]={"command":"test -f prepared && printf 'src/a.ts:1:x\\n'"}
        (self.repo/"docs/health").mkdir(parents=True)
        (self.repo/"docs/health/map.json").write_text(json.dumps(m))
        git=["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t"]
        subprocess.run(git+["add","."],check=True)
        subprocess.run(git+["commit","-qm","tiers"],check=True)
        with mock.patch("builtins.print") as out:
            self.assertEqual(health.main(["start",str(self.repo)]),0)
            run=Path(out.call_args[0][0]); meta=json.loads((run/"run.json").read_text())
            self.assertEqual(meta["clauses"][c["id"]]["d"]["hits"][0]["file"],"src/a.ts")
            self.assertTrue((run/"src/prepared").exists())
            health.main(["brief",str(run),"core","b"])
            brief=json.loads(out.call_args[0][0])
            self.assertIn("src/a.ts",brief["scopeFiles"])
            health.main(["brief",str(run),"core","a"])
            self.assertEqual(json.loads(out.call_args[0][0])["scopeFiles"],brief["scopeFiles"])
            tasks=health.next_(run,[])
            self.assertTrue(all("Start no Agent or Workflow" in t["task"] for t in tasks))

    def test_all_measured_clauses_skip_delegates_and_command_errors_reported(self):
        m = json.loads(json.dumps(MAP)); c=m["criteria"][1]
        for k in c["checks"]:
            k["measured"]={"command":"exit 2"}
        results=health.clause_results(self.repo,[c])
        run, (board, failed)=self.run_with("all-gates",{}, {}, m=m, meta={"chosen":["core.server"],"scoreAreas":[],"clauses":results})
        self.assertEqual(health._scored(m, {"core.server"}, {"clauses":results}),{})
        self.assertIsNone(board["criteria"][0]["grade"])
        self.assertEqual(len(failed),4)
        self.assertIn("`exit 2`",health.render_md(board,""))


    def test_suggest_cli_uses_the_existing_map_pair(self):
        m=json.loads(json.dumps(MAP))
        m["scorers"]=[health.scorer("claude","a"),health.scorer("openai","b")]
        (self.repo/"docs/health").mkdir(parents=True)
        path=self.repo/"docs/health/map.json";path.write_text(json.dumps(m))
        with mock.patch("builtins.print") as output:
            self.assertEqual(health.main(["suggest",str(self.repo)]),0)
            result=json.loads(output.call_args[0][0])
            self.assertEqual(result["scorers"],m["scorers"])
            self.assertEqual(result["wheels"]["target"]["providerInstanceId"],"openai")
            m["scorers"][1]["family"]="unknown";path.write_text(json.dumps(m))
            self.assertEqual(health.main(["suggest",str(self.repo)]),0)
            result=json.loads(output.call_args[0][0])
            self.assertEqual(result["scorers"],[])
            self.assertIn("not in the current config",result["notice"])

    def test_legacy_map_pair_does_not_block_remapping_but_cannot_start(self):
        m=json.loads(json.dumps(MAP))
        m["scorers"]=[{**health.scorer("claude","a"),"family":"old-a"},
                      {**health.scorer("openai","b"),"family":"old-b"}]
        path=self.repo/"docs/health/map.json"
        path.parent.mkdir(parents=True);path.write_text(json.dumps(m))
        git=["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t"]
        subprocess.run(git+["add","."],check=True)
        subprocess.run(git+["commit","-qm","legacy map"],check=True)
        self.assertEqual(health.remembered(m),[])
        # An old unattended run is not an allowed remembered choice either.
        old=health.RUNS/"demo"/"2026-12-10";old.mkdir(parents=True)
        (old/"run.json").write_text(json.dumps({"scorers":m["scorers"]}))
        self.assertEqual(health.remembered(MAP),[])
        with mock.patch("builtins.print") as output:
            self.assertEqual(health.main(["suggest",str(self.repo)]),0)
            out=json.loads(output.call_args[0][0])
            self.assertEqual(out["notice"],"map pair old-a/old-b is not in the current config; the re-map will replace it")
            self.assertEqual(len(out["pairs"]),3)
            self.assertEqual(out["scorers"],[])
            self.assertTrue(all("last used" not in line for line in out["pairs"]))
            self.assertEqual(health.main(["check",str(self.repo)]),1)
            self.assertIn("unknown name",output.call_args[0][0])
            self.assertEqual(health.main(["start",str(self.repo)]),1)
            self.assertIn("scorers:",output.call_args[0][0])
        self.assertEqual(path.read_text(),json.dumps(m))

    def test_start_pair_is_recorded_and_remembered_without_checkout_changes(self):
        self.status["openai"]={"remainingPercent":80}
        path=self.repo/"docs/health/map.json"
        path.parent.mkdir(parents=True)
        original=json.dumps(MAP)
        path.write_text(original)
        git=["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t"]
        subprocess.run(git+["add","."],check=True)
        subprocess.run(git+["commit","-qm","map"],check=True)
        with mock.patch("builtins.print") as output:
            for invalid in ("claude,nope","claude,claude","openai"):
                self.assertEqual(health.main(["start",str(self.repo),"--pair",invalid]),1)
                self.assertIn("--pair:",output.call_args[0][0])
            self.assertEqual(health.main(["start",str(self.repo),"--pair","claude,openai"]),0)
            run=Path(output.call_args[0][0])
            expected=health.pair(["claude","openai"])
            self.assertEqual(json.loads((run/"run.json").read_text())["scorers"],expected)
            self.assertEqual(health.remembered(MAP),expected)
            self.assertEqual(path.read_text(),original)
            self.assertEqual(health._git(self.repo,"status","--porcelain"),"")
            self.assertEqual(health.main(["suggest",str(self.repo),"--only","core.server"]),0)
            suggested=json.loads(output.call_args[0][0])
            self.assertEqual(suggested["scorers"],expected)
            self.assertIn("1 criteria",suggested["pairs"][0])

    def test_profile_and_config_override_models_and_skip_wheels(self):
        custom_cfg = json.loads(json.dumps(health.DEFAULT_CONFIG))
        custom_cfg["runsDir"] = str(self.tmp.name)
        custom_cfg["profiles"] = {
            "single-vendor": {
                "allowSameProvider": True,
                "skipWheels": True,
                "bucket": "custom",
                "scorers": [
                    {"family": "model-a", "provider": "custom", "model": "vendor-big", "options": {"reasoning": "high"}},
                    {"family": "model-b", "provider": "custom", "model": "vendor-fast"},
                ],
                "orchestrator": {"broad": {"provider": "custom", "model": "vendor-big", "options": {"reasoning": "high"}}},
                "runner": {"provider": "custom", "model": "vendor-mini"},
            }
        }
        cfg_file = Path(self.tmp.name) / "custom.json"
        cfg_file.write_text(json.dumps(custom_cfg))
        health.apply_config(cfg_file)
        prof_scorers, _ = health.profile_scorers("single-vendor")
        m=json.loads(json.dumps(MAP));m["scorers"]=prof_scorers
        self.assertEqual(health.check(m,FILES),([],[]))
        path=self.repo/"docs/health/map.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(MAP))
        git=["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t"]
        subprocess.run(git+["add","."],check=True)
        subprocess.run(git+["commit","-qm","map"],check=True)
        with mock.patch("builtins.print") as output:
            self.assertEqual(health.main(["--config",str(cfg_file),"start",str(self.repo),"--profile","single-vendor","--pair","claude,openai"]),1)
            self.assertIn("Do not combine --profile with --pair",output.call_args[0][0])
            saved=dict(self.status);self.status.clear()
            self.assertEqual(health.main(["--config",str(cfg_file),"suggest",str(self.repo),"--profile","single-vendor","--fresh"]),0)
            suggested=json.loads(output.call_args[0][0])
            self.assertEqual(suggested["orchestrator"]["target"],{"providerInstanceId":"custom","model":"vendor-big","options":{"reasoning":"high"}})
            self.assertIn("start options: --profile single-vendor --fresh; broad: yes",suggested["orchestrator"]["task"])
            self.status.update(saved)
            self.assertEqual(health.main(["--config",str(cfg_file),"start",str(self.repo),"--profile","single-vendor"]),0)
            run=Path(output.call_args[0][0])
            meta=json.loads((run/"run.json").read_text())
            self.assertEqual((meta["scorers"],meta["skipWheels"],meta["bucket"]),(prof_scorers,True,"custom"))
            self.assertNotIn("custom",meta["quota"]["before"])
            self.assertEqual(health.main(["--config",str(cfg_file),"tasks",str(run)]),0)
            self.assertEqual(json.loads(output.call_args[0][0])["runner"]["target"],{"providerInstanceId":"custom","model":"vendor-mini"})
        grades={"core.scale.reads":"B","core.server.contracts":"C","core.simplicity.flags":"B","repo.gating.check":"B"}
        other={**grades,"core.server.contracts":"A"}
        flags={"a":[{"what":"retry loop","paths":["src/queue/"]}],"b":[]}
        run2,_=self.run_with("profile-skip",grades,other,wheels=flags,m=m,meta={"skipWheels":True,"scoreAreas":["core","repo"],"scorers":prof_scorers,"bucket":"custom"})
        saved={f:f.read_text() for f in (run2/"raw").glob("*.json")}
        for f in saved:f.unlink()
        finders=health.next_(run2,[])
        self.assertEqual({t["target"]["model"] for t in finders},{"vendor-big","vendor-fast"})
        self.assertTrue(all(t["target"]["providerInstanceId"]=="custom" for t in finders))
        for f,content in saved.items():f.write_text(content)
        following=health.next_(run2,[t["key"] for t in finders])
        self.assertNotIn("wheels",{t["key"] for t in following})
        self.assertTrue(any(t["key"].startswith("check.") for t in following))

    def test_claude_openai_never_emits_google_for_scorers_checkers_or_wheels(self):
        m=json.loads(json.dumps(MAP))
        m["scorers"]=[health.scorer("claude","a"),health.scorer("openai","b")]
        a={"core.scale.reads":"B","core.server.contracts":"A","core.simplicity.flags":"B","repo.gating.check":"A"}
        b={"core.scale.reads":"A","core.server.contracts":"C","core.simplicity.flags":"B","repo.gating.check":"B"}
        flags={"a":[{"what":"retry loop","paths":["src/queue/"]}],"b":[]}
        run,_=self.run_with("no-google",a,b,m=MAP,wheels=flags,meta={"scoreAreas":["core","repo"],"scorers":m["scorers"]})
        saved={f:f.read_text() for f in (run/"raw").glob("*.json")}
        for f in saved:f.unlink()
        finders=health.next_(run,[])
        self.assertEqual({t["target"]["providerInstanceId"] for t in finders},{"anthropic","openai"})
        for f,content in saved.items():f.write_text(content)
        following=health.next_(run,[t["key"] for t in finders])
        self.assertIn("wheels",{t["key"] for t in following})
        self.assertTrue(any(t["key"].startswith("check.a.") for t in following))
        self.assertTrue(any(t["key"].startswith("check.b.") for t in following))
        self.assertTrue(all(t["target"]["providerInstanceId"]!="google" for t in finders+following))
        wheels=next(t["target"] for t in following if t["key"]=="wheels")
        self.assertEqual(wheels,{"providerInstanceId":"openai","model":"gpt-5.4","options":{"reasoningEffort":"medium"}})

    def test_ignore_zero_hits_and_inbox_schema(self):
        c=json.loads(json.dumps(crit("core.server.contracts")))
        c["checks"][0]["probe"]={"command":"printf 'src/a.ts:1:x\\n'"}
        r=health.clause_results(self.repo,[c],ignore=["src/**"])[c["id"]]["d"]
        self.assertEqual(r["hits"],[]);self.assertIs(r["answer"],True)
        m={**MAP,"inbox":[{"command":"rg -n x", "why":"find x", "from":"PR 1"}]}
        self.assertEqual(health.check(m,FILES),([],[]))
        m["inbox"][0]["why"]=""
        self.assertIn("inbox:",";".join(health.check(m,FILES)[0]))

    def test_pin_only_settled_answers_and_return_missing_proof_to_finder(self):
        c=json.loads(json.dumps(crit("core.server.contracts")))
        m={**MAP,"criteria":[c]}
        meta={"sha":"new"}
        old={"id":c["id"],"hash":health.chash(c),"sha":"old","at":"yesterday","scopeFiles":["src/a.ts","src/queue/jobs.ts","src/queue/retry.ts"],
             "scorers":m["scorers"],"proven":{"d":False,"c":True,"b":None,"a":True},"checks":{"d":False,"c":True,"b":None,"a":True},
             "clauses":{k["id"]:{"tier":"llm"} for k in c["checks"]},"a":{"quotes":{"d":QUOTE}}}
        previous={c["id"]:old}
        def pinned(changed):
            r=health.clause_results(self.repo,[c])
            with mock.patch.object(health,"_git",return_value=changed) as git:
                # Scope enumeration uses tracked files, diff uses supplied changed paths.
                with mock.patch.object(health,"scope_files",return_value=old["scopeFiles"]):
                    health.pin_clauses(m,meta,r,previous,self.repo)
            return r[c["id"]]
        r=pinned("")
        self.assertIs(r["d"]["answer"],False);self.assertIs(r["c"]["answer"],True)
        self.assertNotIn("answer",r["b"])
        old["defects"]=[{**QUOTE,"confirmed":True,"harm":"h"}]
        pinned("");self.assertEqual(meta["knownDefects"][c["id"]],old["defects"])
        old["defects"] = []
        r=pinned("src/queue/jobs.ts")
        self.assertIs(r["d"]["answer"],False);self.assertNotIn("answer",r["c"])
        r=pinned("src/a.ts")
        self.assertIsNone(r["d"]["answer"]);self.assertEqual(r["d"]["recheck"],[QUOTE])
        old["a"]["quotes"]["d"]={"file":"src/a.ts","text":"gone proof"}
        r=pinned("src/a.ts")
        self.assertNotIn("answer",r["d"]);self.assertEqual(r["d"]["reason"],"proof gone")

    def test_changed_no_checked_before_finders_and_refuted_proof_rescored(self):
        c=MAP["criteria"][1];result={k["id"]:{"tier":"llm","answer":True} for k in c["checks"]}
        result["d"]={"tier":"llm","answer":None,"recheck":[QUOTE],"reason":"file changed"}
        meta={"chosen":["core.server"],"scoreAreas":[],"clauses":{c["id"]:result}}
        run,_=self.run_with("prior",{}, {},meta=meta)
        tasks=health.next_(run,[])
        self.assertEqual([t["key"] for t in tasks],["prior.a.0"])
        batch=health.prior_claims(MAP,json.loads((run/'run.json').read_text()))
        self.assertEqual(batch[0]["quote"],QUOTE)
        (run/'check').mkdir(exist_ok=True)
        (run/'check/prior.a.0.json').write_text(json.dumps({"answers":[{"claim":batch[0]["claim"],"true":False,"quote":QUOTE}]}))
        with mock.patch("builtins.print"):
            self.assertEqual(health.main(["raw",str(run),"prior.a.0"]),0)
            self.assertEqual(health.main(["claims",str(run),"prior","0"]),0)
        tasks=health.next_(run,["prior.a.0"])
        self.assertEqual([t["key"] for t in tasks],["core.a","core.b"])
        current=json.loads((run/'run.json').read_text())["clauses"][c["id"]]["d"]
        self.assertNotIn("answer",current);self.assertEqual(current["reason"],"proof gone")

    def test_same_commit_no_tokens_fresh_and_preview_do_not_pin(self):
        m=json.loads(json.dumps(MAP))
        m["criteria"][0]["measured"]={"command":"echo 0","max":{g:i for i,g in enumerate("ABCDE")}}
        (self.repo/'docs/health').mkdir(parents=True)
        (self.repo/'docs/health/map.json').write_text(json.dumps(m))
        git=["git","-C",str(self.repo),"-c","user.name=t","-c","user.email=t@t"]
        subprocess.run(git+["add","."],check=True);subprocess.run(git+["commit","-qm","map"],check=True)
        with mock.patch('builtins.print') as output:
            health.main(["start",str(self.repo)])
            run=Path(output.call_args[0][0]);meta=json.loads((run/'run.json').read_text())
            for slot in "ab":
                for area in ("core","repo"):
                    rows=[{"file":f,"verdict":"fine"} for f in health.scope_files(m,meta,area,run/'src')]
                    raw={"area":area,"grades":[{"id":c["id"],"checks":{k["id"]:True for k in c["checks"]},"rows":rows,"why":"screened","fix":""} for c in m["criteria"] if c["area"]==area and "measured" not in c]}
                    (run/'raw'/f'{area}.{slot}.json').write_text(json.dumps(raw))
            board,failed=health.merge(run);self.assertEqual(failed,[])
            health.main(["render",str(run)])
            before=(health.RUNS/'demo/readings.jsonl').read_text()
            self.assertEqual(health.main(["start",str(self.repo)]),0)
            self.assertEqual(output.call_args[0][0],"nothing changed; 0 tokens")
            self.assertEqual((health.RUNS/'demo/readings.jsonl').read_text(),before)
            with mock.patch.object(health,"_command",return_value={"exit":2,"stdout":"","stderr":"gate unavailable"}):
                health.main(["start",str(self.repo)])
                failed_run=Path(output.call_args[0][0])
                self.assertTrue(failed_run.is_dir())  # repeated gate failure never takes the unchanged fast path
                (failed_run/"report.html").write_text("done")
            health.main(["start",str(self.repo),"--fresh"])
            fresh=Path(output.call_args[0][0]);fm=json.loads((fresh/'run.json').read_text())
            self.assertEqual(fm["scoreAreas"],["core","repo"])
            self.assertTrue(all("carried" not in r for ks in fm["clauses"].values() for r in ks.values()))
            health.main(["start",str(self.repo),"--ref","HEAD"])
            preview=Path(output.call_args[0][0]);pm=json.loads((preview/'run.json').read_text())
            self.assertEqual(pm["scoreAreas"],["core","repo"])
            health.merge(preview)
            self.assertEqual((health.RUNS/'demo/readings.jsonl').read_text(),before)

    def test_promotion_proposes_without_committing_and_mapper_reads_inbox(self):
        a={"core.server.contracts":"E"}
        run,_=self.run_with("promote",a,a,meta={"chosen":["core.server"]})
        result=health.promotions(run)
        self.assertEqual(len(result["findings"]),1)
        judgment=health.promotions(run,[{"criterion":"core.server.contracts","clause":"d","command":None,"why":"judgment only"}])
        self.assertEqual(len(judgment["judgment"]),1)
        cmd="printf 'src/%s:1:x\\n' a.ts"
        # Finding file basename may not appear in the command, even when it prints the file.
        rejected=health.promotions(run,[{"criterion":"core.server.contracts","clause":"d","command":cmd}])
        self.assertEqual(len(rejected["rejected"]),1)
        cmd="git grep -n -I -e '^x$' -- 'src/?.ts'"
        accepted=health.promotions(run,[{"criterion":"core.server.contracts","clause":"d","command":cmd}])
        self.assertEqual(len(accepted["inbox"]),1)
        self.assertFalse((self.repo/'docs/health/map.json').exists())
        self.assertEqual(health.inbox(self.repo),[])
        (self.repo/'docs/health').mkdir(parents=True)
        (self.repo/'docs/health/map.json').write_text(json.dumps({**MAP,"inbox":[{"command":"existing", "why":"existing", "from":"PR 1"}]}))
        with mock.patch.object(health,"_git",return_value="0"):
            self.assertEqual(len(health.inbox(self.repo)),2)
        with mock.patch.object(health,"_git",return_value="99999999999"):
            self.assertEqual(len(health.inbox(self.repo)),1)  # consumed by a later mapping commit

    def test_probe_streaks_and_tier_shares(self):
        result={"tier":"probe","command":"probe","hits":[{"file":"src/a.ts"}],"hitReviews":[{"verdict":"fine"}]}
        c={"id":"c","proven":{"k":True},"clauses":{"k":result}}
        tiers,notes=health.probe_notes([c],[c,c])
        self.assertIn("tighten or delete",notes[0])
        self.assertEqual(sum(tiers.values()),0)
        result["hitReviews"][0]["verdict"]="problem";c["proven"]["k"]=False
        tiers,notes=health.probe_notes([c],[c])
        self.assertIn("make this a gate",notes[0]);self.assertEqual(tiers["probe"],1)



class SuggestTest(unittest.TestCase):
    def setUp(self):
        health.apply_config(override={
            **health.DEFAULT_CONFIG,
            "benchmarks": {
                "claude": {"recall": 81, "traps": "0-2", "minutes": 3.6, "usdPerCriterion": 0.41},
                "openai": {"recall": 86, "traps": 4, "minutes": 6.0},
            },
        })

    def test_all_pairs_with_estimates_last_used_first_and_low_quota(self):
        st = {"anthropic": {"remainingPercent": 70}, "google": {"remainingPercent": 60}, "openai": {"remainingPercent": 14.9}}
        m = json.loads(json.dumps(MAP))
        m["scorers"] = health.pair(["claude", "openai"])
        out = health.suggest(st, m)
        self.assertEqual(out["scorers"], m["scorers"])
        self.assertEqual(len(out["pairs"]), 3)
        self.assertTrue(out["pairs"][0].startswith("claude,openai (last used):"))
        self.assertIn("[low quota]", out["pairs"][0])
        self.assertIn("6 min", out["pairs"][0])
        self.assertIn("4 criteria", out["pairs"][0])
        for line in out["pairs"]:
            names=line.split(":")[0].split(" (")[0].split(",")
            self.assertEqual(len({health.SCORERS[n]["provider"] for n in names}),2)
        self.assertEqual(out["wheels"]["bucket"],"openai")
        empty = health.suggest(st)
        self.assertEqual(empty["scorers"], [])
        self.assertIsNone(empty["wheels"])
        self.assertEqual(len(empty["pairs"]),3)


class ReportTest(unittest.TestCase):
    def test_report_links_escaping_grouping_and_empty_cases(self):
        import re
        import report
        # Every LABELS entry is referenced
        used = set(re.findall(r'L\["([^"]+)"\]', Path(report.__file__).read_text()))
        self.assertEqual(used, set(report.LABELS))
        # Empty board, no broad, no swaps, no conventions, missing map
        empty = {"slug": "empty", "startedAt": "2026-12-10T00:00:00", "sha": "1234567890",
                 "done": {"passing": 0, "counted": 0, "done": False}, "cells": {}, "areas": {}, "criteria": [], "failed": []}
        page_empty = health.render_html(empty, "", [], None)
        self.assertNotIn('<p class="r-h">Areas</p>', page_empty)
        self.assertNotIn('<p class="r-h">Across areas</p>', page_empty)
        # broad.md without ## headings still renders
        page_flat = health.render_html(empty, "# Summary\nLine one\nline two.", [], None)
        self.assertIn("<h2>Summary</h2><p>Line one line two.</p>", page_flat)
        # XSS escaping, null swap fields, duplicate broad slugs, wrapped lists, per-area swaps & conventions
        xss = '<img src=x onerror="alert(1)">'
        board = {
            "slug": xss, "startedAt": "2026-12-10T00:00:00", "sha": "abcdef1234", "preview": True, "ref": xss, "reworded": [xss],
            "done": {"passing": 1, "counted": 2, "done": False},
            "cells": {"core": {"scale": "D", "server": "B"}}, "areas": {"core": "D"},
            "criteria": [
                {"id": "core.scale.reads", "area": "core", "angle": "scale", "question": xss, "counted": True, "grade": "D",
                 "disputed": True, "anchorsUnclear": True, "previous": "B", "carried": "2026-12-01T00:00:00",
                 "a": {"grade": "B", "why": xss, "evidence": xss, "fix": xss},
                 "b": {"grade": "D", "why": "bad", "evidence": "src/a.ts:1", "fix": ""},
                 "measured": {"count": None, "command": xss, "error": xss}},
                {"id": "core.server.ok", "area": "core", "angle": "server", "question": "ok?", "counted": True, "grade": "B",
                 "disputed": False, "a": {"grade": "B", "why": "fine", "evidence": "src/a.ts:1", "fix": ""}, "b": None},
            ],
            "failed": [xss], "drift": [xss], "skipped": [xss],
            "batches": [{"worst": "D", "criteria": ["core.scale.reads"], "files": ["src/a.ts"]}],
        }
        swaps = [
            {"library": xss, "linesDeleted": xss, "files": ["src/a.ts"], "fit": xss, "migration": xss, "link": "javascript:alert(1)"},
            {"library": None, "linesDeleted": None, "files": ["other/x.ts"], "fit": None, "migration": None, "link": "https://example.com"},
        ]
        convs = [
            {"area": "core", "kinds": ["server"], "slot": "a", "topic": "errors", "rule": xss, "examples": ""},
            {"area": "core", "kinds": ["server"], "slot": "b", "topic": "errors", "rule": "plain", "examples": ""},
        ]
        areas = [{"key": "core", "kinds": ["server"], "owns": ["ledger"], "scope": ["src/**"]}]
        broad = "## Themes\n- first\n  wrapped\n\n1. step one\n   continued\n\n## Themes!\n- second"
        page = report.render(board, broad, swaps, convs, areas, health.ANGLES, health._single)
        self.assertNotIn("<img", page)
        self.assertNotIn('href="javascript:', page)
        self.assertIn('href="https://example.com"', page)
        self.assertIn("<ul><li>first wrapped</li></ul>", page)
        self.assertIn("<ol><li>step one continued</li></ol>", page)
        # Per-area swap matches only src/**, not other/**; conventions grouped once under "errors"
        area_sec = page[page.index('id="area-core"'):page.index('id="broad-themes"')]
        self.assertIn("src/a.ts", area_sec)
        self.assertNotIn("other/x.ts", area_sec)
        self.assertEqual(area_sec.count("<dt>errors</dt>"), 1)
        # Every internal #href points to a unique existing id
        ids = re.findall(r'\bid="([^"]+)"', page)
        self.assertEqual(len(ids), len(set(ids)))
        hrefs = re.findall(r'\bhref="#([^"]+)"', page)
        self.assertTrue(all(h in set(ids) for h in hrefs))
        self.assertIn('id="broad-themes-2"', page)


if __name__ == "__main__":
    unittest.main()
