#!/usr/bin/env python3
"""codebase-health-audit: the plain-code half of the skill (no model judgment here).

  Global option (any command): [--config <path>] (or HEALTH_CONFIG env var, or ~/.config/codebase-health-audit/config.json)

  suggest [<repo> [start options] [--broad yes|no]]
                          all allowed pairs with estimates, optional live quota, and orchestrator availability;
                          with a repo, also the orchestrator's exact {target, task}
  check   <repo>          validate docs/health/map.json and list tracked files no area covers
  start   <repo> [<bucket>] [--only s,..] [--skip s,..] [--since <sha>|last] [--paths glob,..] [--ignore glob,..]
          [--ref <branch|sha>] [--pair name,name] [--profile <name>] [--force] [--fresh]
                          fetch, snapshot the default branch (or --ref: a preview, never in the history) into
                          <run>/src, preflight quota, run measured counts, print the run path; exit 1 = stop.
                          Refused while another run of the repo (or preview of that ref) is under way; --force overrides.
                          s = an area, an angle (across areas) or a cell (area.angle); --since keeps only areas whose
                          files changed (plus repo); --only and --paths force cells in (--paths: the areas holding those
                          files, scorers focus there); --skip and --ignore (paths scorers never read) win over everything.
                          Unchosen cells keep their latest reading
  inbox   <repo>          committed map inbox plus accepted audit proposals for the next mapper
  promote <run> [proposals.json] list unlocated confirmed problems, or validate proposals into the mapper inbox
  tasks   <run>           the runner's exact {target, task}
  next    <run> [<key>..] the delegates to start now (scorers, a retry, checker batches, the wheels check), each
                          {key, role, target, task}, after marking the finished keys; [] = wait; done = merged
  brief   <run> <area> <slot>  what one scorer needs: the area, every area's scope, its criteria to grade this run, ignore and focus (JSON)
  raw     <run> <area>.<slot>|check.<slot>.<n>  check one scorer's (or checker batch's) file against its shape and the
                          code; prints ok or every problem
  claims  <run> <slot> [<n>]  the other scorer's claims this slot's model must rule on (batch n: a checker's brief)
  compare <runA> <runB>   the repeat-run check: % same, % within one letter, swings of 2+, unknowns, clause flips
  merge   <run>           merge the raw files and rulings, write scoreboard.json + wheels-todo.json (`next` runs it)
  wheels  <run>           the standing top 10 library swaps, from every run's wheels-checked.json
  state   <slug> [s,..]   latest reading per criterion (grade, date, run, sha, models), from readings.jsonl
  runs    <slug>          every run's metadata: date, sha, clone, cells, ignore, scorers, done line
  conventions <run>       the conventions scorers reported, grouped by kind then area, for the broad read
  render  <run>           scoreboard.json (+ wheels, broad.md) -> report.md + report.html; records quota after
"""
from __future__ import annotations

import bisect
import fnmatch
import hashlib
import itertools
import json
import os
import signal
import shutil
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import report  # (the HTML report)

GRADES = tuple("ABCDE")  # A best ... E absent; lower index is better (harm is a defect badge, never a letter)
TIERS = ("D", "C", "B", "A")  # a clause gates one tier; the letter is one below the lowest tier with a false clause
VAGUE = re.compile(r"\b(some|several|rare|rarely|few|mostly|most of|many|largely)\b", re.I)
SHARED = ("structure", "modularity", "reuse", "scale", "gating")
KINDS = ("server", "frontend", "pipeline", "agent", "library", "infra", "scripts", "native")
ANGLES = SHARED + KINDS + ("simplicity",)  # column order; simplicity is shown, never counted
GROWN = 1.25  # a checked candidate is re-checked once it is 25% bigger
HERE = Path(__file__).absolute().parent  # task texts point here, so a worktree copy of the skill runs a whole pilot
BUSY_HOURS = 2  # age-based lock; a crashed run blocks this long or until --force
BATCH = 40  # most claims one checker task rules on
DEFAULT_CONFIG_PATH = Path.home() / ".config/codebase-health-audit/config.json"

DEFAULT_CONFIG: dict = {
    "runsDir": "~/.local/share/codebase-health-audit",
    "scorers": {
        "claude": {"provider": "anthropic", "model": "claude-sonnet-4-6", "label": "Claude Sonnet"},
        "gemini": {"provider": "google", "model": "gemini-2.5-pro", "label": "Gemini Pro"},
        "openai": {"provider": "openai", "model": "gpt-5.4", "label": "GPT-5.4", "options": {"reasoningEffort": "medium"}},
    },
    "orchestrator": {
        "broad": [{"provider": "anthropic", "model": "claude-opus-4-6", "label": "Claude Opus", "options": {"effort": "high"}}],
        "incremental": {"provider": "anthropic", "model": "claude-haiku-4-5", "label": "Claude Haiku"},
    },
    "runner": {"provider": "anthropic", "model": "claude-haiku-4-5", "label": "Claude Haiku"},
    "wheels": {"prefer": ["gemini", "openai"]},
    "profiles": {},
    "benchmarks": {},
    "quotaCommand": None,
}

CONFIG: dict = {}
CONFIG_PATH: str | None = None
SCORERS: dict[str, dict] = {}
RUNS: Path = Path.home() / ".local/share/codebase-health-audit"


def _normalize_spec(spec: dict, default_label: str = "") -> dict:
    provider = spec["provider"]
    return {
        "provider": provider,
        "bucket": spec.get("bucket") or provider,
        "model": spec["model"],
        "label": spec.get("label") or default_label or spec["model"],
        **({"options": spec["options"]} if spec.get("options") else {}),
    }


def _target(t: dict) -> dict:
    return {"providerInstanceId": t["provider"], "model": t["model"], **({"options": t["options"]} if t.get("options") else {})}


def load_config(path: str | Path | None = None) -> dict:
    """Load config from explicit path, HEALTH_CONFIG env var, or ~/.config/codebase-health-audit/config.json."""
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    chosen = path or os.environ.get("HEALTH_CONFIG")
    file = Path(chosen).expanduser() if chosen else (DEFAULT_CONFIG_PATH if DEFAULT_CONFIG_PATH.is_file() else None)
    if file is not None:
        raw = json.loads(file.read_text())
        if not isinstance(raw, dict):
            raise ValueError(f"config must be a JSON object: {file}")
        for key in ("runsDir", "scorers", "orchestrator", "runner", "wheels", "profiles", "benchmarks", "quotaCommand"):
            if key in raw:
                cfg[key] = raw[key]
    return cfg


def apply_config(path: str | Path | None = None, override: dict | None = None) -> dict:
    global CONFIG, CONFIG_PATH, SCORERS, RUNS
    CONFIG_PATH = str(Path(path).expanduser().resolve()) if path else (str(Path(os.environ["HEALTH_CONFIG"]).expanduser().resolve()) if os.environ.get("HEALTH_CONFIG") else None)
    CONFIG = json.loads(json.dumps(override)) if override is not None else load_config(path)
    SCORERS = {name: _normalize_spec(spec, name) for name, spec in (CONFIG.get("scorers") or {}).items()}
    runs_dir = os.environ.get("HEALTH_RUNS_DIR") or CONFIG.get("runsDir") or DEFAULT_CONFIG["runsDir"]
    RUNS = Path(runs_dir).expanduser()
    return CONFIG


apply_config()


def _cfg_flag() -> str:
    return f" --config {CONFIG_PATH}" if CONFIG_PATH else ""


def _git(repo, *args) -> str:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout.strip()


def _usable(st: dict | None) -> bool:
    return not st or (not st.get("blocked") and st.get("remainingPercent", 100) > 0)


def _status(no_cache: bool = False) -> dict[str, dict]:
    """Optional live quota hook: runs config.quotaCommand if set, else returns {} (no quota gating)."""
    cmd = CONFIG.get("quotaCommand")
    if not cmd:
        return {}
    env = {**os.environ, **({"HEALTH_NO_CACHE": "1"} if no_cache else {})}
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, env=env)
    if r.returncode != 0 or not r.stdout.strip():
        return {}
    data = json.loads(r.stdout)
    return data if isinstance(data, dict) else {}


def _as_list(val) -> list[dict]:
    if not val:
        return []
    return list(val) if isinstance(val, list) else [val]


def _pick_spec(specs, status: dict[str, dict]) -> dict | None:
    items = [_normalize_spec(s) for s in _as_list(specs)]
    if not items:
        return None
    if not status:
        return items[0]
    return next((s for s in items if _usable(status.get(s["bucket"]))), None)


def _profile(name: str) -> dict:
    profiles = CONFIG.get("profiles") or {}
    if name not in profiles or not isinstance(profiles[name], dict):
        avail = ", ".join(sorted(profiles)) or "none configured"
        raise ValueError(f"--profile: unknown profile {name!r} (available: {avail})")
    return profiles[name]


def _inline_scorer(spec: dict, slot: str, name: str = "") -> dict:
    norm = _normalize_spec(spec, name)
    return {"slot": slot, "family": spec.get("family") or name or norm["model"], "bucket": norm["bucket"],
            "label": norm["label"], "target": _target(norm)}


def scorer(name: str, slot: str) -> dict:
    target = SCORERS[name]
    return {"slot": slot, "family": name, "bucket": target["bucket"], "label": target["label"], "target": _target(target)}


def profile_scorers(name: str) -> tuple[list[dict], bool]:
    prof = _profile(name)
    raw = prof.get("scorers")
    if not isinstance(raw, list) or len(raw) != 2:
        raise ValueError(f"--profile {name}: scorers must list 2 scorer names or target specs")
    allow_same = bool(prof.get("allowSameProvider"))
    chosen = [scorer(item, slot) if isinstance(item, str) else _inline_scorer(item, slot, f"{name}-{slot}")
              for slot, item in zip("ab", raw)]
    if not allow_same and chosen[0]["target"]["providerInstanceId"] == chosen[1]["target"]["providerInstanceId"]:
        raise ValueError(f"--profile {name}: choose two different providers (or set allowSameProvider: true)")
    return chosen, allow_same


def _matches_profile(scorers) -> bool:
    for name in CONFIG.get("profiles") or {}:
        try:
            expected, _ = profile_scorers(name)
        except ValueError:
            continue
        if scorers == expected:
            return True
    return False


def scorer_errors(scorers, allow_same_provider: bool = False) -> list[str]:
    errs = []
    scorers = scorers if isinstance(scorers, list) else []
    if len(scorers) != 2 or not all(isinstance(s, dict) and isinstance(s.get("target"), dict) for s in scorers) or {s.get("slot") for s in scorers} != {"a", "b"}:
        errs.append("scorers: need exactly 2 entries with slots a and b, bucket and target")
    in_profile = _matches_profile(scorers)
    for s in scorers:
        name = s.get("family") if isinstance(s, dict) else None
        if in_profile:
            continue
        if not isinstance(name, str) or name not in SCORERS:
            avail = ", ".join(sorted(SCORERS))
            errs.append(f"scorers: unknown name {name!r}; choose from {avail}")
            continue
        expected = scorer(name, s.get("slot"))
        if s.get("bucket") != expected["bucket"] or s.get("target") != expected["target"]:
            errs.append(f"scorers: {name} must match its configured target and bucket")
    if any(isinstance(s, dict) and "coverage" in s for s in scorers):
        errs.append("scorers: drop coverage; full file coverage is mandatory")
    providers = [s["target"].get("providerInstanceId") for s in scorers if isinstance(s, dict) and isinstance(s.get("target"), dict)]
    if len(providers) == 2 and len(set(providers)) != 2 and not (allow_same_provider or in_profile):
        errs.append("scorers: choose two different providers")
    return errs


def remembered(m: dict) -> list[dict]:
    runs = sorted((RUNS / m["repo"]).glob("*/run.json"))
    chosen = json.loads(runs[-1].read_text()).get("scorers", m["scorers"]) if runs else m["scorers"]
    return [] if scorer_errors(chosen) else chosen


def pair(names: list[str]) -> list[dict]:
    if len(names) != 2 or any(n not in SCORERS for n in names):
        raise ValueError(f"--pair: choose two names from {', '.join(sorted(SCORERS))}")
    chosen = [scorer(n, slot) for slot, n in zip("ab", names)]
    if chosen[0]["target"]["providerInstanceId"] == chosen[1]["target"]["providerInstanceId"]:
        raise ValueError("--pair: choose two different providers")
    return chosen


def pair_estimates(status: dict, m: dict | None, chosen: list[dict], criteria: list[dict] | None = None) -> list[str]:
    bench = CONFIG.get("benchmarks") or {}
    cs = criteria if criteria is not None else (m or {}).get("criteria", [])
    count = sum("measured" not in c and any("measured" not in k for k in c.get("checks", [{}])) for c in cs)
    names = [s["family"] for s in chosen]
    pairs = [ns for ns in itertools.combinations(SCORERS, 2) if SCORERS[ns[0]]["provider"] != SCORERS[ns[1]]["provider"]]
    pairs.sort(key=lambda ns: set(ns) != set(names))
    lines = []
    for ns in pairs:
        entries = pair(list(ns))
        costs, quality, times, low = [], [], [], False
        for name, entry in zip(ns, entries):
            b = bench.get(name) or {}
            if b.get("recall") is not None:
                quality.append(f"{name} {b['recall']}% recall/{b.get('traps', '?')} traps")
            mins = b.get("minutes")
            times.append(None if mins in (None, "?") else float(str(mins).split("-")[-1]))
            remaining = status.get(entry["bucket"], {}).get("remainingPercent")
            quota = b.get("quotaPerCriterion")
            usd = b.get("usdPerCriterion")
            need = float(quota) * count if quota not in (None, "?") else None
            spend = f"~${float(usd) * count:.2f}" if usd not in (None, "?") else (f"~{need:.2f}pp" if need is not None else None)
            rem_part = f"{remaining}% left" if remaining is not None else None
            basis = f" ({b['basis']})" if b.get("basis") else ""
            detail = ", ".join(x for x in (spend, rem_part) if x) or entry["target"]["model"]
            costs.append(f"{name}: {detail}{basis}")
            low |= remaining is not None and remaining - (need or 0) < 15
        parts = []
        if quality:
            parts.append("; ".join(quality))
        if any(t is not None for t in times):
            parts.append(f"~{max(t for t in times if t is not None):g} min" + ("+ unknown" if None in times else ""))
        parts.append(f"{count} criteria: " + "; ".join(costs))
        label = ",".join(names if set(ns) == set(names) else ns)
        lines.append(f"{label}{' (last used)' if set(ns) == set(names) else ''}: {'; '.join(parts)}{' [low quota]' if low else ''}")
    return lines


def _wheels_target(chosen: list[dict]) -> dict | None:
    wcfg = CONFIG.get("wheels")
    if not wcfg or (isinstance(wcfg, dict) and wcfg.get("skip")):
        return None
    if isinstance(wcfg, dict) and "provider" in wcfg and "model" in wcfg:
        norm = _normalize_spec(wcfg)
        return {"bucket": norm["bucket"], "target": _target(norm)}
    prefer = wcfg.get("prefer") if isinstance(wcfg, dict) else None
    if isinstance(prefer, list):
        for name in prefer:
            hit = next((s for s in chosen if s.get("family") == name), None)
            if hit:
                return {"bucket": hit["bucket"], "target": hit["target"]}
        return chosen[0] and {"bucket": chosen[0]["bucket"], "target": chosen[0]["target"]} if chosen else None
    return None


def suggest(status: dict[str, dict], m: dict | None = None) -> dict:
    orch_cfg = CONFIG.get("orchestrator") or {}
    broad_orch = _pick_spec(orch_cfg.get("broad"), status)
    inc_orch = _pick_spec(orch_cfg.get("incremental"), status) or broad_orch
    runner_spec = _pick_spec(CONFIG.get("runner"), status) or inc_orch
    chosen = m["scorers"] if m is not None and not scorer_errors(m.get("scorers")) else []
    wheels = _wheels_target(chosen)
    return {
        "scorers": chosen,
        "pairs": pair_estimates(status, m, chosen),
        "orchestratorBroad": broad_orch and {"bucket": broad_orch["bucket"], "target": _target(broad_orch)},
        "orchestratorIncremental": inc_orch and {"bucket": inc_orch["bucket"], "target": _target(inc_orch)},
        "runner": runner_spec and {"bucket": runner_spec["bucket"], "target": _target(runner_spec)},
        "wheels": wheels,
    }


def chash(c: dict) -> str:
    parts = [c["question"], c.get("labels"), [{k: clause[k] for k in ("id", "grade", "ask")} for clause in c["checks"]] if "checks" in c else None] + ([c["measured"]] if "measured" in c else [])
    return hashlib.sha1(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:12]


def check(m: dict, files: list[str], ignore: list[str] = ()) -> tuple[list[str], list[str]]:
    errs, drift = [], []
    if not isinstance(m.get("repo"), str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", m["repo"]):
        errs.append("repo: need a non-empty slug (letters, digits, ., _, -)")
    inbox = m.get("inbox", [])
    if not isinstance(inbox, list) or any(not isinstance(e, dict) or not all(isinstance(e.get(k), str) and e[k].strip() for k in ("command", "why", "from")) for e in inbox):
        errs.append("inbox: a list of {command, why, from} non-empty strings")
    areas = {a.get("key"): a for a in m.get("areas", [])}
    if len(areas) != len(m.get("areas", [])):
        errs.append("duplicate area keys")
    if "repo" not in areas:
        errs.append("missing the repo row (area 'repo')")
    errs += scorer_errors(m.get("scorers"))
    if "setup" in m and not (isinstance(m["setup"], str) and m["setup"].strip()):
        errs.append("setup: a non-empty command")
    for a in areas.values():
        if a["key"] != "repo" and not set(a.get("kinds") or []) <= set(KINDS):
            errs.append(f"{a['key']}: unknown kinds {a.get('kinds')}")
        if a["key"] != "repo" and not a.get("scope"):
            errs.append(f"{a['key']}: empty scope")
        for g in a.get("scope", []):
            if not any(fnmatch.fnmatch(f, g) for f in files):
                drift.append(f"{a['key']}: scope {g} matches no tracked file")
    owner: dict[str, str] = {}
    for a in areas.values():
        owns = a.get("owns")
        if owns is not None and not isinstance(owns, list):
            errs.append(f"{a['key']}: owns must be a list of names")
            continue
        for store in owns or []:
            if not isinstance(store, str) or not store.strip() or store in owner:
                errs.append(f"{a['key']}: owns {store!r} (must be a non-empty name no other area owns"
                            + (f"; {owner[store]} does)" if isinstance(store, str) and store in owner else ")"))
                continue
            owner[store] = a["key"]
    ids, cells = set(), {}
    for c in m.get("criteria", []):
        cid, area, angle = c.get("id", ""), c.get("area"), c.get("angle")
        if cid in ids:
            errs.append(f"{cid}: duplicate id")
        ids.add(cid)
        if area not in areas or angle not in ANGLES or not cid.startswith(f"{area}.{angle}."):
            errs.append(f"{cid}: id must be <area>.<angle>.<slug> with a known area and angle")
            continue
        if angle == "scale" and not areas[area].get("grows"):
            errs.append(f"{cid}: scale criteria only on areas marked grows")
        if angle in KINDS and angle not in (areas[area].get("kinds") or []):
            errs.append(f"{cid}: angle {angle} is not one of {area}'s kinds")
        labels = c.get("labels")
        if not c.get("question") or not isinstance(labels, dict) or set(labels) != set(GRADES) or not all(labels.values()):
            errs.append(f"{cid}: needs a question and short labels A-E (anchors are now labels + checks)")
        if "measured" not in c:
            ks = c.get("checks") if isinstance(c.get("checks"), list) else []
            ok = all(isinstance(k, dict) and isinstance(k.get("id"), str) and k.get("grade") in TIERS and isinstance(k.get("ask"), str)
                     and k["ask"].strip() for k in ks)
            if not 3 <= len(ks) <= 6 or not ok or len({k["id"] for k in ks}) != len(ks) or not {"A", "B"} <= {k["grade"] for k in ks}:
                errs.append(f"{cid}: checks: 3-6 yes/no clauses with unique ids, grade D|C|B|A (at least one A and one B), and an ask")
            errs += [f"{cid}.{k['id']}: vague word '{v.group()}': name the count or the thing" for k in ks if ok
                     and (v := VAGUE.search(k["ask"]))]
        for k in c.get("checks", []):
            if not isinstance(k, dict):
                continue
            for tier in ("measured", "probe"):
                v = k.get(tier)
                if tier in k and not (tier == "probe" and v is None) and not (isinstance(v, dict) and isinstance(v.get("command"), str) and v["command"].strip()):
                    errs.append(f"{cid}.{k.get('id')}: {tier} needs a command")
            if "measured" in k and "probe" in k:
                errs.append(f"{cid}.{k.get('id')}: choose measured or probe")
            ask = k.get("ask", "")
            if re.search(r"\b(at least marked|same as (the )?(clause|check)|see (clause|check))\b", ask, re.I):
                errs.append(f"{cid}.{k.get('id')}: state the property, not a loose threshold or another clause")
        if "from" in c and not (isinstance(c["from"], list) and all(isinstance(x, str) and x.strip() and x != cid for x in c["from"])):
            errs.append(f"{cid}: from must list the old criterion ids it replaces")
        if "measured" in c:
            ms = c["measured"]
            mx = ms.get("max") if isinstance(ms, dict) and isinstance(ms.get("max"), dict) else None
            vals = [mx.get(g) for g in GRADES] if mx is not None else []
            if not isinstance(ms, dict) or not (isinstance(ms.get("command"), str) and ms["command"].strip()) \
                    or mx is None or not all(type(v) is int for v in vals) or vals != sorted(vals):
                errs.append(f"{cid}: measured needs a command and ascending integer max for A-E")
        cells[(area, angle)] = cells.get((area, angle), 0) + 1
    errs += [f"{a}.{g}: {n} criteria (max 6)" for (a, g), n in cells.items() if n > 6]
    errs += [f"{a}: no criteria" for a in areas if not any(k[0] == a for k in cells)]
    hubs = m.get("hubs")
    if hubs is not None and (not isinstance(hubs, list) or not all(isinstance(h, str) and h.strip() for h in hubs)):
        errs.append("hubs: a list of globs")
    globs = [g for a in areas.values() for g in a.get("scope", [])] + m.get("exclude", [])
    uncovered = [f for f in files if not any(fnmatch.fnmatch(f, g) for g in [*globs, *ignore])]
    drift += [f"uncovered: {f}" for f in uncovered[:50]] + ([f"... {len(uncovered) - 50} more uncovered"] if len(uncovered) > 50 else [])
    return errs, drift


def _default(clone) -> str:
    try:
        return _git(clone, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    except subprocess.CalledProcessError:
        return "HEAD"  # no origin (a local repo): its checked-out commit


def _map_at(clone, ref: str) -> dict:
    return json.loads(_git(clone, "show", f"{ref}:docs/health/map.json"))


def _code(meta: dict) -> str:
    """Where a run's code is: its snapshot while it exists, else the main clone."""
    return meta["src"] if meta.get("src") and Path(meta["src"]).is_dir() else meta["repo"]


def _age_h(meta: dict) -> float:
    return (datetime.now(timezone.utc) - datetime.fromisoformat(meta["startedAt"])).total_seconds() / 3600


def _busy(home: Path, ref: str | None) -> Path | None:
    """An unfinished run under BUSY_HOURS old (for a preview: of the same ref)."""
    for f in home.glob("*/run.json"):
        meta = json.loads(f.read_text())
        if not (f.parent / "report.html").exists() and _age_h(meta) < BUSY_HOURS and (ref is None or meta.get("ref") == ref):
            return f.parent
    return None


def _prune(clone, slug: str) -> None:
    """Remove snapshots of finished or abandoned runs."""
    for src in [*(RUNS / slug).glob("*/src"), *(RUNS / slug).glob("previews/*/src")]:
        meta = json.loads((src.parent / "run.json").read_text())
        if (src.parent / "report.html").exists() or _age_h(meta) >= BUSY_HOURS:
            subprocess.run(["git", "-C", str(clone), "worktree", "remove", "--force", str(src)], capture_output=True)
    subprocess.run(["git", "-C", str(clone), "worktree", "prune"], capture_output=True)


def _map_hash(run: Path) -> str:
    return hashlib.sha1((run / "map.json").read_bytes()).hexdigest()[:12]


def measure(repo, criteria: list[dict], cache: dict | None = None) -> dict[str, dict]:
    """Legacy criterion-level counts; share executions with clause commands during start."""
    cache = cache if cache is not None else {}
    out = {}
    for c in criteria:
        if "measured" not in c:
            continue
        command = c["measured"]["command"]
        if command not in cache:
            cache[command] = _command(repo, command, 600)
        r = cache[command]
        nums = re.findall(r"-?\d+", r["stdout"])
        count = int(nums[-1]) if r["exit"] == 0 and nums else None
        err = ((r["stderr"] or r["stdout"]).strip()[-300:] or f"exit {r['exit']}") if r["exit"] != 0 else ("" if nums else "no integer in stdout")
        out[c["id"]] = {"count": count, "error": err}
    return out


def _command(repo, command: str, timeout: int) -> dict:
    """Run an approved map command; stop its child processes on timeout."""
    p = subprocess.Popen(command, shell=True, cwd=repo, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout)
        return {"exit": p.returncode, "stdout": out, "stderr": err}
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        return {"exit": None, "stdout": "", "stderr": f"exceeded {timeout}s"}


def clause_results(repo, criteria: list[dict], setup: str | None = None, cache: dict | None = None, ignore: list[str] = ()) -> dict:
    """One execution per distinct command; gates use exits, probes use strictly parsed candidate lines."""
    cache, out = cache if cache is not None else {}, {}
    prepared = _command(repo, setup, 600) if setup else {"exit": 0}
    requests = [(c, k, "measured" if "measured" in k else "probe") for c in criteria if "measured" not in c for k in c["checks"]]
    limits = {}
    for _, k, tier in requests:
        if k.get(tier):
            cmd = k[tier]["command"]
            limit = 5 if tier == "probe" else 600 if k[tier].get("slow") else 10
            limits[cmd] = min(limits.get(cmd, limit), limit)
    limits |= {c["measured"]["command"]: 600 for c in criteria if "measured" in c and c["measured"]["command"] not in limits}
    for command, limit in limits.items():
        cache[command] = _command(repo, command, limit) if prepared["exit"] == 0 else {"exit": None, "stdout": "", "stderr": f"setup failed: {setup}"}
    index = 0
    for c, k, tier in requests:
        result = {"tier": "llm"}
        if k.get(tier):
            command = k[tier]["command"]
            r, hits, bad = cache[command], [], []
            for line in r["stdout"].splitlines():
                if not line.strip():
                    continue
                match = re.fullmatch(r"(.+?):([1-9][0-9]*):(.*)", line)
                if match:
                    file, n, text = match.groups()
                    file = file.removeprefix("./")
                    path = (Path(repo) / file).resolve()
                    if Path(repo).resolve() not in path.parents or not path.is_file() or int(n) > len(path.read_text(errors="replace").splitlines()):
                        bad.append(line)
                    else:
                        hits.append({"id": f"{index}:{file}:{n}", "file": file, "line": int(n), "text": text})
                else:
                    bad.append(line)
            result = {"tier": tier, "command": command, "hits": hits, "error": ""}
            if tier == "probe":
                if r["exit"] != 0 or bad or len(hits) > 60:
                    result.update(answer=None, error=r["stderr"].strip() or f"exit {r['exit']}; {len(bad)} malformed lines; {len(hits)} hits (max 60)")
                else:
                    result["hits"] = [h for h in hits if not any(fnmatch.fnmatch(h["file"], g) for g in ignore)]
                    if not result["hits"]:
                        result["answer"] = True
            else:
                result["answer"] = True if r["exit"] == 0 else False if r["exit"] is not None and hits else None
                if result["answer"] is None:
                    result["error"] = r["stderr"].strip() or f"exit {r['exit']} without path:line: violations"
                if hits:
                    h = hits[0]
                    result["quote"] = {"file": h["file"], "text": (Path(repo) / h["file"]).read_text(errors="replace").splitlines()[h["line"] - 1]}
            index += 1
        out.setdefault(c["id"], {})[k["id"]] = result
    return out


def scope_files(m: dict, meta: dict, area: str, code) -> list[str]:
    scope = next(a["scope"] for a in m["areas"] if a["key"] == area)
    return [f for f in _git(code, "ls-files").splitlines() if any(fnmatch.fnmatch(f, g) for g in scope)
            and not any(fnmatch.fnmatch(f, g) for g in meta.get("ignore", []))]


def _quotes(reading: dict, key: str) -> list[dict]:
    quotes = [q for s in "ab" for k, q in ((reading.get(s) or {}).get("quotes") or {}).items() if k == key]
    quotes += reading.get("clauses", {}).get(key, {}).get("quotes", [])
    return list({(q["file"], q["text"]): q for q in quotes}.values())


def pin_clauses(m: dict, meta: dict, clauses: dict, previous: dict, code) -> None:
    """Carry only settled answers; commands already ran. Changed, intact no-quotes go to a checker first."""
    diffs = {}
    for c in m["criteria"]:
        if c["id"] not in clauses:
            continue
        old = previous.get(c["id"], {})
        scope = scope_files(m, meta, c["area"], code)
        try:
            if old and old["sha"] not in diffs:
                diffs[old["sha"]] = set(_git(code, "diff", "--name-only", old["sha"], meta["sha"]).splitlines())
            changed = diffs[old["sha"]] if old else set(scope)
        except (KeyError, subprocess.CalledProcessError):
            changed = set(scope) | set(old.get("scopeFiles", []))
        scope_changed = bool(changed & (set(scope) | set(old.get("scopeFiles", [])))) or scope != old.get("scopeFiles")
        for k, result in clauses[c["id"]].items():
            before = old.get("clauses", {}).get(k, {})
            quotes = _quotes(old, k)
            answer = old.get("proven", {}).get(k)
            reason = "file changed" if scope_changed else "not settled"
            same_hits = sorted((h["file"], h["text"]) for h in result.get("hits", [])) == sorted((h["file"], h["text"]) for h in before.get("hits", []))
            if old.get("hash") != chash(c) or old.get("scorers") != m["scorers"] or before.get("command") != result.get("command") or before.get("tier") != result["tier"]:
                reason = "map changed"
            elif result["tier"] == "measured":
                reason = "gate result changed" if old.get("checks", {}).get(k) is not result.get("answer") else "gate rerun"
            elif result.get("error") or before.get("error") or type(answer) is not bool:
                reason = "not settled"
            elif not same_hits:
                reason = "new hit"
            elif any(quoted(code, q) is None for q in quotes) or answer is False and not quotes:
                reason = "proof gone"
            elif c["area"] == "repo" and old.get("sha") != meta["sha"]:
                reason = "file changed"
            elif any(not d.get("confirmed") or d["file"] in changed or quoted(code, d) is None for d in old.get("defects", [])):
                reason = "proof gone"
            elif answer is False and any(q["file"] in changed for q in quotes):
                result.update(answer=None, recheck=quotes)
                reason = "file changed"
            elif not any(h["file"] in changed for h in result.get("hits", [])) and not any(q["file"] in changed for q in quotes) and (answer is False or result["tier"] == "probe" or not scope_changed):
                result.update(answer=answer, carried=old["at"], quotes=quotes, hitReviews=before.get("hitReviews", []))
                meta.setdefault("knownDefects", {})[c["id"]] = old.get("defects", [])
                reason = "unchanged"
            result["reason"] = reason


def prior_claims(m: dict, meta: dict) -> list[dict]:
    return [{"claim": f"{cid}|{key}|prior{i}", "criterion": cid, "ask": next(k["ask"] for c in m["criteria"] if c["id"] == cid for k in c["checks"] if k["id"] == key),
             "answer": False, "quote": q} for cid, ks in meta.get("clauses", {}).items() for key, r in ks.items() for i, q in enumerate(r.get("recheck", []))]


def promotions(run: Path, proposals: list[dict] | None = None) -> dict:
    """Propose only: the mapper commits accepted candidates at its next re-map."""
    m, meta, code = _load(run)
    board = json.loads((run / "scoreboard.json").read_text())
    todo = []
    for c in board["criteria"]:
        for k, answer in c.get("proven", {}).items():
            if answer is not False or c.get("clauses", {}).get(k, {}).get("tier") == "measured":
                continue
            for q in _quotes(c, k):
                if quoted(code, q) is None:
                    continue
                if not any(h["file"] == q["file"] and abs(h["line"] - quoted(code, q)) <= 5 for h in c.get("clauses", {}).get(k, {}).get("hits", [])):
                    todo.append({"criterion": c["id"], "clause": k, "quote": q})
    accepted, rejected, judgment = [], [], []
    for p in proposals or []:
        matches = [t for t in todo if t["criterion"] == p.get("criterion") and t["clause"] == p.get("clause")]
        cmd = p.get("command")
        if matches and "command" in p and cmd is None:
            judgment.append({**p, "why": p.get("why") or "judgment only"})
            continue
        if not matches or not isinstance(cmd, str) or not cmd.strip() or any(t["quote"]["file"] in cmd or Path(t["quote"]["file"]).name in cmd for t in matches):
            rejected.append({**p, "reason": "not a pending finding or command names the finding file"})
            continue
        c = {"id": "promotion", "checks": [{"id": "candidate", "probe": {"command": cmd}}]}
        result = clause_results(code, [c])["promotion"]["candidate"]
        if result.get("error") or not any(h["file"] == t["quote"]["file"] for h in result["hits"] for t in matches):
            rejected.append({**p, "reason": result.get("error") or "misses confirmed file"})
        else:
            accepted.append({"command": cmd, "why": f"{p['criterion']}.{p['clause']}", "from": str(run)})
    if proposals is not None:
        (run / "inbox.json").write_text(json.dumps(accepted, indent=1))
    return {"findings": todo, "inbox": accepted, "rejected": rejected, "judgment": judgment}


def inbox(repo) -> list[dict]:
    """The mapper's input: committed entries plus proposals newer than the last mapping commit."""
    map_file = Path(repo) / "docs/health/map.json"
    if not map_file.exists():
        return []
    m = json.loads(map_file.read_text())
    mapped = int(_git(repo, "log", "-1", "--format=%ct", "--", "docs/health/map.json") or "0")
    entries = list(m.get("inbox", []))
    for run in _runs(m["repo"]):
        meta = json.loads((run / "run.json").read_text())
        file = run / "inbox.json"
        if file.exists() and not meta.get("preview") and file.stat().st_mtime > mapped:
            entries += json.loads(file.read_text())
    return list({(e["command"], e["why"], e["from"]): e for e in entries}.values())


def _clause_answers(row: dict, c: dict, meta: dict, code) -> dict:
    answers = _answers(row, code)
    for k, result in meta.get("clauses", {}).get(c["id"], {}).items():
        if "answer" in result:
            answers[k] = result["answer"]
    return answers


def _row_errs(raw: dict, cs: list[dict], m: dict, meta: dict, code) -> list[str]:
    """Every pending hit and scope file needs a row; file rows only promise screening."""
    errs = []
    files = scope_files(m, meta, raw["area"], code)
    for g in raw["grades"]:
        rows = g.get("rows")
        if not isinstance(rows, list):
            errs.append(f"{g['id']}: rows required")
            continue
        c = next(c for c in cs if c["id"] == g["id"])
        results = meta["clauses"][c["id"]]
        required = {(k, h["id"]): h for k, r in results.items() if r["tier"] == "probe" and "answer" not in r for h in r["hits"]}
        seen, bad = set(), set()
        for row in rows:
            file, key = row.get("file"), (row.get("clause"), row.get("hit"))
            if not isinstance(file, str) or not (Path(code) / file).is_file():
                errs.append(f"{g['id']}: row file {file!r} does not exist")
            if "hit" in row:
                hit = required.get(key)
                if not hit or file != hit["file"]:
                    errs.append(f"{g['id']}: unknown hit id or wrong file {key}")
                elif key in seen:
                    errs.append(f"{g['id']}: duplicate hit id {key}")
                else:
                    seen.add(key)
            if row.get("verdict") == "problem":
                k = row.get("clause")
                if k not in results or "answer" in results[k] or results[k]["tier"] == "probe" and key not in required:
                    errs.append(f"{g['id']}: problem row needs clause and its hit id when probed")
                elif quoted(code, {"file": file, "text": row.get("text")}) is None:
                    errs.append(f"{g['id']}.{k}: problem row quote not found")
                else:
                    bad.add(k)
            elif row.get("verdict") != "fine":
                errs.append(f"{g['id']}: row verdict must be fine or problem")
        errs += [f"{g['id']}: missing hit id {k}" for k in required.keys() - seen]
        if any(r["tier"] == "llm" and "answer" not in r for r in results.values()):
            missing = set(files) - {r.get("file") for r in rows}
            errs += [f"{g['id']}: missing screened file {f}" for f in sorted(missing)]
        for k, result in results.items():
            answer = g["checks"][k]
            if "answer" in result:
                if answer is not result["answer"]:
                    errs.append(f"{g['id']}.{k}: must use command answer {result['answer']}")
            elif answer is not None and answer != (k not in bad):
                errs.append(f"{g['id']}.{k}: answer must follow problem rows")
    return errs


def measured_grade(c: dict, count: int | None) -> str | None:
    if count is None:
        return None
    return next((g for g in GRADES if count <= c["measured"]["max"][g]), "E")


def batches(criteria: list[dict], hubs: list[str]) -> list[dict]:
    """Fixes below B grouped by shared files within one area (hubs and the repo row never join): one batch = one PR."""
    groups: list[dict] = []
    for c in criteria:
        if not c["counted"] or c["grade"] in (None, "A", "B"):
            continue
        files = {r["file"] for s in ("a", "b") if c.get(s) for r in c[s].get("rows") or [] if r.get("verdict") == "problem"}
        joins = {f for f in files if not any(fnmatch.fnmatch(f, h) for h in hubs)}
        hit = [g for g in groups if g["area"] == c["area"] != "repo" and g["joins"] & joins]  # within one area only
        merged = {"area": c["area"], "criteria": [c["id"]] + [i for g in hit for i in g["criteria"]], "joins": joins.union(*(g["joins"] for g in hit)),
                  "files": files.union(*(g["files"] for g in hit)), "worst": worst([c["grade"]] + [g["worst"] for g in hit])}
        groups = [g for g in groups if g not in hit] + [merged]
    return sorted(({"criteria": sorted(g["criteria"]), "files": sorted(g["files"]), "worst": g["worst"]} for g in groups),
                  key=lambda b: (-GRADES.index(b["worst"]), -len(b["criteria"]), b["criteria"][0]))


def _under(f: str, p: str) -> bool:
    """A tracked file matches a path given as the file itself, a glob, or a folder."""
    return f == p or fnmatch.fnmatch(f, p) or f.startswith(p.rstrip("/") + "/")


def _cell(c: dict) -> str:
    return f"{c['area']}.{c['angle']}"


def select(m: dict, only: list[str], skip: list[str]) -> tuple[list[str], list[str]]:
    """Cells chosen by area, angle or area.angle selectors; returns (cells, unknown selectors)."""
    cells = sorted({_cell(c) for c in m["criteria"]})
    hit = lambda cell, sel: sel in (cell, *cell.split("."))  # noqa: E731
    unknown = [x for x in only + skip if not any(hit(c, x) for c in cells)]
    chosen = [c for c in cells if (not only or any(hit(c, x) for x in only)) and not any(hit(c, x) for x in skip)]
    return chosen, unknown


def legacy(r: dict) -> dict:
    """A reading or board row from before F was retired: its F reads as E with a confirmed defect badge."""
    if r.get("grade") != "F":
        return r
    return {**r, "grade": "E", "defects": [*(r.get("defects") or []), {"criterion": r["id"], "harm": "graded F before defects became badges",
                                                                       "file": "", "slot": "", "confirmed": True}]}


def readings(slug: str) -> list[dict]:
    try:
        return [legacy(json.loads(line)) for line in (RUNS / slug / "readings.jsonl").read_text().splitlines() if line.strip()]
    except FileNotFoundError:
        return []


def latest(slug: str, exclude_run: str | None = None) -> dict[str, dict]:
    """The newest reading per criterion id (append-only log, so the last line wins)."""
    return {r["id"]: r for r in readings(slug) if r.get("run") != exclude_run}


def _append(slug: str, run_name: str, rows: list[dict]) -> None:
    log = RUNS / slug / "readings.jsonl"
    kept = [r for r in readings(slug) if r.get("run") != run_name]  # a re-merge replaces its own readings
    log.write_text("".join(json.dumps(r) + "\n" for r in kept + rows))


def _csv(opts: dict, key: str) -> list[str]:
    return [x.strip() for x in opts.get(key, "").split(",") if x.strip()]


def run_cells(m: dict, opts: dict, tracked: list[str], clone, sha: str) -> list[str]:
    """One selection for start and its pre-command estimate; pinning happens afterward."""
    split = lambda key: _csv(opts, key)  # noqa: E731
    cells, unknown = select(m, split("--only"), split("--skip"))
    if unknown:
        raise ValueError(f"Unknown area, angle or cell: {', '.join(unknown)}")
    unskipped = select(m, [], split("--skip"))[0]
    forced = set(cells) if "--only" in opts else set()
    areas_of = lambda files: {a["key"] for a in m["areas"] if any(fnmatch.fnmatch(f, g) for f in files for g in a.get("scope", []))}  # noqa: E731
    if "--paths" in opts:
        hits = areas_of([f for f in tracked if any(_under(f, g) for g in split("--paths"))])
        if not hits:
            raise ValueError("--paths matches no area's files.")
        forced |= {c for c in unskipped if c.split(".")[0] in hits}
        cells = sorted(forced) if opts.get("--since", "last") == "last" else cells
    if "--since" in opts:
        changed = lambda old: areas_of(_git(clone, "diff", "--name-only", old, sha).splitlines())  # noqa: E731
        if opts["--since"] != "last":
            touched = changed(opts["--since"]) | {"repo"}
            cells = sorted({c for c in unskipped if c.split(".")[0] in touched} | forced)
    if not cells:
        raise ValueError("Nothing selected.")
    return cells


def _incremental(slug: str, fresh: bool, preview: bool) -> bool:
    """After a baseline, runs pin settled clauses unless --fresh or a preview."""
    return bool(_runs(slug)) and not fresh and not preview


def _runs(slug: str) -> list[Path]:
    return sorted(p.parent for p in (RUNS / slug).glob("*/scoreboard.json"))


def _need(prev: dict | None, bucket: str, areas: int) -> float:
    """What the last run really spent in this bucket, scaled to this run's scored areas; no history: 0."""
    q = (prev or {}).get("quota", {})
    before, after = q.get("before", {}).get(bucket), q.get("after", {}).get(bucket)
    used = (before - after) if before is not None and after is not None else 0
    if used <= 0:
        return 0.0  # first run, or a reset mid-run: unknown
    return used * areas / max(len(prev.get("scoreAreas") or []), 1)


def preflight(m: dict, status: dict, prev: dict | None, self_bucket: str | None, areas: int) -> list[str]:
    if not status:
        return []  # no quota hook configured
    short = []
    buckets = {s["bucket"] for s in m["scorers"]} | ({self_bucket} if self_bucket else set())
    for b in buckets:
        st, need = status.get(b), _need(prev, b, areas)
        if not st:
            continue  # bucket has no window reported by quotaCommand
        if st.get("blocked") or st["remainingPercent"] <= 0 or st["remainingPercent"] < need:
            short.append(f"{b}: {st['remainingPercent']}% left, needs {need:.0f}%" + (" (5-hour window used up)" if st.get("blocked") else ""))
    return short


def ladder(checks: list[dict], answers: dict) -> str | None:
    """Walk D, C, B, A: a false clause stops one letter below its tier; an unanswered one first = not assessed."""
    for t in TIERS:
        vals = [answers.get(k["id"]) for k in checks if k["grade"] == t]
        if False in vals:
            return GRADES[GRADES.index(t) + 1]
        if None in vals:
            return None
    return "A"


def _norm(text: str) -> str:
    return " ".join(text.split())


def quoted(code, q) -> int | None:
    """The line where a quote's text starts in its file under `code` (whitespace-insensitive), or None."""
    if not (isinstance(q, dict) and isinstance(q.get("file"), str) and isinstance(q.get("text"), str) and _norm(q["text"])):
        return None
    f = (Path(code) / q["file"]).resolve()
    if not f.is_file() or Path(code).resolve() not in f.parents:
        return None
    text, starts, pos = f.read_text(errors="replace"), [], 0
    for line in text.splitlines():  # where each line begins in the normalised text
        starts.append(pos)
        pos += len(_norm(line)) + 1 if _norm(line) else 0
    at = _norm(text).find(_norm(q["text"]))
    return None if at < 0 else bisect.bisect_right(starts, at)


def _valid(raw, area: str, cs: list[dict]) -> str | None:
    """Shape only (quotes are checked against the code by `raw` and `merge`); every problem, not the first."""
    if not isinstance(raw, dict) or raw.get("area") != area or not isinstance(raw.get("grades"), list):
        return "not {area, grades: [...]}"
    ids = {c["id"]: c for c in cs}
    got = [g.get("id") for g in raw["grades"] if isinstance(g, dict)]
    if len(got) != len(raw["grades"]) or sorted(got) != sorted(ids):
        return f"ids differ: missing {sorted(set(ids) - set(got))}, extra {sorted(set(got) - set(ids))}"
    errs = []
    for g in raw["grades"]:
        want = {k["id"] for k in ids[g["id"]]["checks"]}
        ans, quotes = g.get("checks"), g.get("quotes") or {}
        if not isinstance(quotes, dict):
            errs.append(f"{g['id']}: quotes must be {{<clause id>: {{file, text}}}}")
            continue
        if not isinstance(ans, dict) or set(ans) != want or not all(v is None or isinstance(v, bool) for v in ans.values()):
            errs.append(f"{g['id']}: checks must answer exactly {sorted(want)} with true, false or null")
            continue
        errs += [f"{g['id']}.{k}: a false needs a quote {{file, text}}" for k, v in ans.items()
                 if v is False and "rows" not in g and not any(x["id"] == k and "measured" in x for x in ids[g["id"]]["checks"]) and not (isinstance(quotes, dict) and isinstance(quotes.get(k), dict))]
        why, fix, files = g.get("why"), g.get("fix"), g.get("rows", g.get("files"))
        valid_rows = isinstance(files, list) and all(isinstance(x, dict if "rows" in g else str) for x in files)
        if not (isinstance(why, str) and why.strip()) or (fix is not None and not isinstance(fix, str)) or not valid_rows:
            errs.append(f"{g['id']}: needs why, rows (a list) and fix (a string)")
    for d in raw.get("defects") or []:
        if not (isinstance(d, dict) and d.get("criterion") in ids and all(isinstance(d.get(k), str) and d[k].strip() for k in ("harm", "file", "text"))):
            errs.append(f"defect {d!r}: needs criterion (one of yours), harm, file and text")
    return "; ".join(errs) or None


def _proof(raw: dict, code) -> list[str]:
    """Quotes, files and defects that don't match the code at the run's commit."""
    errs = []
    for g in raw["grades"]:
        errs += [f"{g['id']}.{k}: quote not found in {q.get('file') if isinstance(q, dict) else q}" for k, q in (g.get("quotes") or {}).items()
                 if g["checks"].get(k) is False and quoted(code, q) is None]
        errs += [f"{g['id']}: file {f} does not exist" for f in g.get("files", []) if not (Path(code) / f).is_file()]
    errs += [f"defect on {d['criterion']}: quote not found in {d['file']}" for d in raw.get("defects") or []
             if quoted(code, {"file": d["file"], "text": d["text"]}) is None]
    return errs


def _chosen(m: dict, meta: dict) -> set[str]:
    return set(meta["chosen"]) if "chosen" in meta else {_cell(c) for c in m["criteria"]}


def _scored(m: dict, chosen: set[str], meta: dict | None = None) -> dict[str, list[dict]]:
    """The criteria scorers grade this run, per area (chosen cells, never `measured`)."""
    by_area: dict[str, list[dict]] = {}
    for c in m["criteria"]:
        if _cell(c) in chosen and "measured" not in c and not (meta and c["id"] in meta.get("clauses", {}) and all("answer" in r for r in meta["clauses"][c["id"]].values())):
            by_area.setdefault(c["area"], []).append(c)
    return by_area


def _load_raw(f: Path, area: str, cs: list[dict]) -> tuple[dict | None, str | None]:
    try:
        raw = json.loads(f.read_text())
        for g in raw.get("grades", []):
            if isinstance(g.get("rows"), list):
                g["quotes"] = {r["clause"]: {"file": r["file"], "text": r["text"]} for r in g["rows"]
                               if isinstance(r, dict) and r.get("verdict") == "problem" and all(k in r for k in ("clause", "file", "text"))}
        return raw, _valid(raw, area, cs)
    except Exception as e:  # missing or not JSON
        return None, type(e).__name__


def _claim(cid: str, key: str, slot: str) -> str:
    return f"{cid}|{key}|{slot}"


def _answers(row: dict, code) -> dict:
    """A scorer's answers: a false without a quote found at the commit is voided."""
    return {k: v if v is not False or quoted(code, (row.get("quotes") or {}).get(k)) else None for k, v in row["checks"].items()}


def _defects(raw: dict | None, code) -> list[dict]:
    return [d for d in (raw or {}).get("defects") or [] if quoted(code, {"file": d["file"], "text": d["text"]})]


def _load(run: Path) -> tuple[dict, dict, str]:
    meta = json.loads((run / "run.json").read_text())
    m = json.loads((run / "map.json").read_text())
    m["scorers"] = meta.get("scorers", m.get("scorers", []))
    return m, meta, _code(meta)


def _raws(run: Path, m: dict, meta: dict) -> dict:
    """Valid raw files by (area, slot)."""
    out = {}
    for area, cs in _scored(m, _chosen(m, meta), meta).items():
        for s in m["scorers"]:
            raw, err = _load_raw(run / "raw" / f"{area}.{s['slot']}.json", area, cs)
            if not err and ("clauses" not in meta or not _raw_errs(run, area, s["slot"], cs, _code(meta))):
                out[(area, s["slot"])] = raw
    return out


def claims(run: Path, checker: str) -> list[dict]:
    """What the other scorer claims that `checker`'s model must rule on: every proven false clause it gave alone (the
    checker's own scorer did not also answer false, or is missing), and every defect it reported."""
    m, meta, code = _load(run)
    other = next(s["slot"] for s in m["scorers"] if s["slot"] != checker)
    raws, out = _raws(run, m, meta), []
    for area, cs in _scored(m, _chosen(m, meta), meta).items():
        theirs, mine = raws.get((area, other)), raws.get((area, checker))
        if not theirs:
            continue
        rows = {g["id"]: g for g in theirs["grades"]}
        own = {g["id"]: g for g in mine["grades"]} if mine else {}
        for c in cs:
            ta = _clause_answers(rows[c["id"]], c, meta, code)
            ma = _clause_answers(own[c["id"]], c, meta, code) if c["id"] in own else {}
            out += [{"claim": _claim(c["id"], k["id"], other), "criterion": c["id"], "ask": k["ask"], "answer": False,
                     "quote": rows[c["id"]]["quotes"][k["id"]]} for k in c["checks"] if ta[k["id"]] is False and ma.get(k["id"]) is not False and "answer" not in meta.get("clauses", {}).get(c["id"], {}).get(k["id"], {})]
        out += [{"claim": _claim(d["criterion"], f"defect{i}", other), "criterion": d["criterion"], "harm": d["harm"],
                 "quote": {"file": d["file"], "text": d["text"]}} for i, d in enumerate(_defects(theirs, code))]
    return out


def pack(cl: list[dict], size: int = BATCH) -> list[list[dict]]:
    """Claims in batches of at most `size`, grouped by the quoted file so a checker reads each file once."""
    out: list[list[dict]] = []
    for _, group in itertools.groupby(sorted(cl, key=lambda c: (c["quote"]["file"], c["claim"])), key=lambda c: c["quote"]["file"]):
        group = list(group)
        if out and len(out[-1]) + len(group) <= size:
            out[-1] += group
        else:
            out += [group[i:i + size] for i in range(0, len(group), size)]
    return out


def _check_errs(code, f: Path, batch: list[dict]) -> list[str]:
    """Every claim of the batch without a valid ruling in its file (a ruling quotes the code, or says null)."""
    try:
        rows = json.loads(f.read_text()).get("answers")
    except Exception as e:
        return [f"{f.name}: {type(e).__name__}, need {{answers: [{{claim, true, quote}}]}}"]
    ok = {r.get("claim") for r in rows or [] if isinstance(r, dict) and ("true" in r and r["true"] is None
          or isinstance(r.get("true"), bool) and quoted(code, r.get("quote")))} if isinstance(rows, list) else set()
    return [f"{c['claim']}: missing, or true not one of true, false, null with a quote {{file, text}} found in the code"
            for c in batch if c["claim"] not in ok]


def _rulings(run: Path, code) -> dict[str, bool]:
    """Checker answers with a proven quote: claim id -> True (confirmed) or False (refuted)."""
    out = {}
    for f in sorted((run / "check").glob("*.json")):
        try:
            rows = json.loads(f.read_text()).get("answers") or []
        except Exception:
            continue
        out |= {r["claim"]: r["true"] for r in rows if isinstance(r, dict) and isinstance(r.get("true"), bool) and quoted(code, r.get("quote"))}
    return out


def worst(grades):
    gs = list(grades)
    return None if not gs or None in gs else max(gs, key=GRADES.index)


def wheels_todo(run: Path, m: dict, meta: dict) -> list[dict]:
    """Write wheels-todo.json: the valid raw files' wheel flags not checked yet (or grown since)."""
    flags = [w for raw in _raws(run, m, meta).values() if isinstance(raw.get("wheels"), list)
             for w in raw["wheels"] if isinstance(w, dict) and isinstance(w.get("paths"), list)]
    todo = [c for c in candidates(flags, _code(meta), meta.get("ignore") or []) if not _checked(c, meta["slug"])]
    (run / "wheels-todo.json").write_text(json.dumps(todo, indent=1))
    return todo


def probe_notes(criteria: list[dict], history: list[dict]) -> tuple[dict, list[str]]:
    tiers = {"measured": 0, "probe": 0, "llm": 0}
    notes = []
    for c in criteria:
        for key, answer in c.get("proven", {}).items():
            r = c.get("clauses", {}).get(key, {})
            if answer is False:
                tiers[r.get("tier", "llm")] += 1
            if r.get("tier") != "probe" or not r.get("hits"):
                continue
            earlier = [p.get("clauses", {}).get(key, {}) for p in reversed(history) if p["id"] == c["id"]]
            for verdict, count, action in (("problem", 2, "make this a gate"), ("fine", 3, "tighten or delete this probe")):
                streak = 0
                for prior in [r, *earlier]:
                    reviews = prior.get("hitReviews", [])
                    if prior.get("command") != r.get("command") or not reviews or not all(h["verdict"] == verdict for h in reviews):
                        break
                    streak += 1
                if streak >= count:
                    notes.append(f"{c['id']}.{key}: {action} ({streak} consecutive runs)")
    return tiers, notes


def merge(run: Path) -> tuple[dict | None, list[str]]:
    m, meta, _ = _load(run)
    if meta.get("mapHash") and _map_hash(run) != meta["mapHash"]:
        return None, ["map.json changed after start: a map change means a new run, never an edit"]
    if meta.get("src") and not Path(meta["src"]).is_dir():
        return None, ["the run's snapshot is gone, so its quotes can't be checked: start a new run"]
    code = _code(meta)
    rulings = _rulings(run, code)
    unruled: list[str] = []
    chosen = _chosen(m, meta)
    by_area = _scored(m, chosen, meta)
    raws, failed, conventions, found = {}, [], [], {}
    kinds = {a["key"]: a.get("kinds") or ["repo"] for a in m["areas"]}
    for area, cs in by_area.items():
        for s in m["scorers"]:
            f = run / "raw" / f"{area}.{s['slot']}.json"
            raw, err = _load_raw(f, area, cs)
            if not err and "clauses" in meta:
                err = "; ".join(_raw_errs(run, area, s["slot"], cs, code)) or None
            if err:
                failed.append(f"{f.name}: {err}")
                continue
            raws[(area, s["slot"])] = {g["id"]: g for g in raw["grades"]}
            for i, d in enumerate(_defects(raw, code)):
                key = _claim(d["criterion"], f"defect{i}", s["slot"])
                if rulings.get(key) is not False:  # refuted harm is dropped
                    found.setdefault(d["criterion"], []).append({**d, "slot": s["slot"], "confirmed": rulings.get(key) is True})
                    unruled += [key] if key not in rulings else []
            if isinstance(raw.get("conventions"), list):
                conventions += [{"area": area, "kinds": kinds[area], "slot": s["slot"], **{k: str(v.get(k, "")) for k in ("topic", "rule", "examples")}}
                                for v in raw["conventions"] if isinstance(v, dict) and v.get("rule")]

    failed += [f"{cid}.{k}: `{r['command']}`: {r['error']}" for cid, ks in meta.get("clauses", {}).items() for k, r in ks.items() if r.get("error")]
    slug, name = meta["slug"], run.name
    prev = latest(slug, exclude_run=name)
    prev_run = next((p for p in reversed(_runs(slug)) if p != run), None)
    prev_board = json.loads((prev_run / "scoreboard.json").read_text()) if prev_run else {}
    who = m["scorers"]
    out, fresh, skipped, reworded = [], [], [], []
    for c in m["criteria"]:
        h = chash(c)
        if c["id"] in prev and prev[c["id"]].get("hash") != h:
            reworded.append(c["id"])
        p = prev.get(c["id"]) if prev.get(c["id"], {}).get("hash") == h else None
        olds = [prev[o] for o in c.get("from", []) if o in prev]  # renamed, split or merged: its trend goes on
        if c["id"] not in prev and olds and _cell(c) in chosen:  # trend only; an old reading is never carried as this one's grade
            p = {"grade": worst(r["grade"] for r in olds)}
        base = {"id": c["id"], "area": c["area"], "angle": c["angle"], "question": c["question"], "hash": h,
                "counted": c["angle"] != "simplicity"}
        if _cell(c) not in chosen:  # not scored this run: its latest reading, labelled with its date, never fresh
            if not p:  # never scored: skipped, left out of the grid, the count and the report
                skipped.append(c)
                continue
            out.append({**base, **{k: p.get(k) for k in ("grade", "a", "b", "disputed", "measured", "defects", "single") if k in p},
                        "anchorsUnclear": False, "previous": p["grade"], "trend": "carried", "carried": p["at"]})
            continue
        if "measured" in c:
            got = meta.get("measured", {}).get(c["id"], {})
            grade, a, b, disputed = measured_grade(c, got.get("count")), None, None, False
            extra = {"mapHash": meta.get("mapHash"), "measured": {"count": got.get("count"), "command": c["measured"]["command"], "error": got.get("error", "")}, "reason": "gate result changed" if p and p.get("grade") != grade else "gate rerun"}
        else:
            own = {}
            for s in ("a", "b"):
                row = raws.get((c["area"], s), {}).get(c["id"])
                if row:
                    ans = _clause_answers(row, c, meta, code)
                    ev = "; ".join(f"{q['file']}:{quoted(code, q)}" for k, q in (row.get("quotes") or {}).items() if ans.get(k) is False)
                    own[s] = {**row, "answers": ans, "grade": ladder(c["checks"], ans), "evidence": ev}
            a, b = own.get("a"), own.get("b")
            merged, proven = {}, {}  # proven: a yes only one scorer gave (partner null, voided or missing) is unknown
            for k in c["checks"]:  # a false both gave stands; a lone one stands only once the other model confirms it
                said = [own[s]["answers"].get(k["id"]) if s in own else None for s in ("a", "b")]
                result = meta.get("clauses", {}).get(c["id"], {}).get(k["id"], {})
                if "answer" in result:
                    merged[k["id"]] = proven[k["id"]] = result["answer"]
                elif said.count(False) == 1:
                    key = _claim(c["id"], k["id"], "ab"[said.index(False)])
                    merged[k["id"]] = proven[k["id"]] = None if key not in rulings else not rulings[key]
                    unruled += [key] if key not in rulings else []
                else:
                    merged[k["id"]] = False if False in said else True if True in said else None
                    proven[k["id"]] = merged[k["id"]] if said.count(None) == 0 or merged[k["id"]] is not True else None
            grade = ladder(c["checks"], merged)
            single = bool(grade) and ladder(c["checks"], proven) != grade  # this letter rests on a lone yes
            if single and grade in ("A", "B"):  # a lone pass is not proof: only C or lower stands
                grade = single = None
            defects = found.get(c["id"], []) + meta.get("knownDefects", {}).get(c["id"], [])
            disputed = bool(a and b and a["grade"] and b["grade"]) and abs(GRADES.index(a["grade"]) - GRADES.index(b["grade"])) >= 2
            stored = json.loads(json.dumps(meta.get("clauses", {}).get(c["id"], {})))
            for k, r in stored.items():
                r["quotes"] = _quotes({"a": a, "b": b, "clauses": {k: r}}, k)
                if r.get("quote"):
                    r["quotes"] = [r["quote"]]
                if "carried" not in r:
                    r["hitReviews"] = []
                    for hit in r.get("hits", []):
                        verdicts = [next((row["verdict"] for row in (own.get(slot) or {}).get("rows", []) if row.get("clause") == k and row.get("hit") == hit["id"]), None) for slot in "ab"]
                        verdict = "problem" if proven.get(k) is False and "problem" in verdicts else "fine" if verdicts == ["fine", "fine"] else "unknown"
                        r["hitReviews"].append({"file": hit["file"], "text": hit["text"], "verdict": verdict})
            extra = {"checks": merged, "proven": proven, "defects": defects, "single": bool(single), "clauses": stored,
                     "scopeFiles": scope_files(m, meta, c["area"], code), "mapHash": meta.get("mapHash"),
                     "reason": ", ".join(sorted({r.get("reason", "fresh run" if meta.get("fresh") else "file changed") for r in stored.values()})) or "file changed"}
        trend = "new" if not p or not p.get("grade") or not grade else \
            ("same" if p["grade"] == grade else "better" if GRADES.index(grade) < GRADES.index(p["grade"]) else "worse")
        rec = {**base, "grade": grade, "a": a, "b": b, "disputed": disputed, **extra,
               "anchorsUnclear": disputed and bool(p and p.get("disputed")), "previous": p and p.get("grade"), "trend": trend}
        out.append(rec)
        if grade or a or b or extra:
            fresh.append({**{k: rec[k] for k in ("id", "area", "angle", "hash", "grade", "a", "b", "disputed")}, **extra,
                          "run": name, "at": meta["startedAt"], "sha": meta["sha"], "scorers": who})
    tier_counts, notes = probe_notes(out, [r for r in readings(slug) if r.get("run") != name])
    if not meta.get("preview"):  # a preview never enters the history
        _append(slug, name, fresh)
    (run / "conventions.json").write_text(json.dumps(conventions, indent=1))
    cells: dict[str, dict[str, list]] = {}
    for c in out:
        cells.setdefault(c["area"], {}).setdefault(c["angle"], []).append(c["grade"])
    cells = {a: {g: worst(v) for g, v in angles.items()} for a, angles in cells.items()}
    counted = [c for c in out if c["counted"]]
    passing = sum(1 for c in counted if c["grade"] in ("A", "B"))
    todo = wheels_todo(run, m, meta)
    skipped_out = sorted({c["area"] if c["area"] not in cells else _cell(c) if c["angle"] not in cells[c["area"]] else c["id"] for c in skipped})
    board = {
        **meta, "tierCounts": tier_counts, "probeNotes": notes, "scorers": m["scorers"], "failed": failed, "unruled": sorted(unruled), "criteria": out, "cells": cells,
        "areas": {a: worst(v for g, v in angles.items() if g != "simplicity") for a, angles in cells.items()},
        "done": {"passing": passing, "counted": len(counted), "done": bool(counted) and passing == len(counted)},
        "quota": meta["quota"], "wheelsTodo": len(todo), "skipped": skipped_out, "reworded": reworded, "batches": batches(out, m.get("hubs") or []),
        "moves": {**{t: sum(1 for c in out if c["trend"] == t) for t in ("better", "worse", "same", "new", "carried")},
                  "since": prev_board.get("startedAt"), "passingBefore": prev_board.get("done", {}).get("passing")},
    }
    (run / "scoreboard.json").write_text(json.dumps(board, indent=1))
    return board, failed


def _raw_errs(run: Path, area: str, slot: str, cs: list[dict], code) -> list[str]:
    raw, err = _load_raw(run / "raw" / f"{area}.{slot}.json", area, cs)
    if err:
        return [err]
    m, meta, _ = _load(run)
    return _proof(raw, code) + (_row_errs(raw, cs, m, meta, code) if "clauses" in meta else [])


def next_(run: Path, finished: list[str]) -> list[dict] | str:
    """The delegates to start now, after marking `finished` keys: scorers (one retry each), then, once every score file
    is ok or out of tries, the first merge, the wheels check and the checker batches beside it (one retry each, for
    the missing or invalid rulings only), then the final merge: a `done` line. Stamps each stage's start and end."""
    m, meta, code = _load(run)
    tasks, stages, now = meta.setdefault("tasks", {}), meta.setdefault("stages", {}), datetime.now(timezone.utc).isoformat()
    for k in finished:
        if k in tasks:
            tasks[k]["done"] = True
    out, slots = [], {s["slot"]: s["target"] for s in m["scorers"]}

    def step(key: str, errs: list[str], target: dict, text: str, role: str = "review", retries: int = 1) -> bool:
        """Start, retry or wait on one delegate; True once it is settled (its file is ok, or it is out of tries)."""
        t = tasks.get(key)
        if not errs or t and t.get("done") and t["tries"] > retries:
            return True
        if t and not t.get("done"):
            return False
        if t:
            text += f" Your file fails with: {'; '.join(errs)}. Fix only that, keep everything else."
        tasks[key] = {"tries": (t or {}).get("tries", 0) + 1}
        out.append({"key": key, "role": role, "target": target, "task": f"[{key}] Start no Agent or Workflow, agents or workflows. {text}"})
        return False

    def stage(name: str, settled: bool) -> bool:
        s = stages.setdefault(name, {"start": now})
        if settled:
            s.setdefault("end", now)
        return settled

    cfg = _cfg_flag()
    prior = prior_claims(m, meta)
    if prior:
        settled = [step(f"prior.a.{n}", _check_errs(code, run / "check" / f"prior.a.{n}.json", batch), slots["a"],
                        f'Read {HERE}/grid.md ("Checking"). Claims: python3 {HERE}/health.py{cfg} claims {run} prior {n}. '
                        f'Repo: {code}. Write {run}/check/prior.a.{n}.json and nothing else. '
                        f'Validate with python3 {HERE}/health.py{cfg} raw {run} prior.a.{n}.') for n, batch in enumerate(pack(prior))]
        if not stage("prior", all(settled)):
            (run / "run.json").write_text(json.dumps(meta, indent=1))
            return out
        rulings = _rulings(run, code)
        for cid, ks in meta["clauses"].items():
            for key, r in ks.items():
                if "recheck" in r:
                    quotes = r.pop("recheck")
                    if all(rulings.get(f"{cid}|{key}|prior{i}") is True for i in range(len(quotes))):
                        r.update(answer=False, quotes=quotes)
                    else:
                        r.pop("answer", None)
                        r["reason"] = "proof gone"
        meta["scoreAreas"] = sorted(_scored(m, _chosen(m, meta), meta))
        (run / "run.json").write_text(json.dumps(meta, indent=1))
    by_area = _scored(m, _chosen(m, meta), meta)
    scored = [step(f"{a}.{s}", _raw_errs(run, a, s, by_area[a], code), slots[s],
                   f'Read {HERE}/grid.md ("Scoring"). Your brief: python3 {HERE}/health.py{cfg} brief {run} {a} {s}. Repo: {code}. '
                   f'Read the code, never run it. Write your raw file to {run}/raw/{a}.{s}.json and nothing else.')
              for a in meta.get("scoreAreas", []) for s in slots]
    first = "end" not in stages.get("score", {})
    done = stage("score", all(scored))
    if done and first:
        wheels_todo(run, m, meta)  # the wheels check starts now, beside the checkers; the one merge comes last
    if done:
        w = None if meta.get("skipWheels") else json.loads((run / "wheels-todo.json").read_text()) and ({"target": None} if "wheels" in tasks else ({"target": meta["wheelsTarget"]} if meta.get("wheelsTarget") else suggest(_status(), m)["wheels"]))
        wheels = not w or stage("wheels", step("wheels", [] if (run / "wheels-checked.json").exists() else ["no wheels-checked.json"],
                                               w["target"], f'Read {HERE}/grid.md ("Wheels check"). Run: {run}. Repo: {code}.',
                                               "research", retries=0))
        checked = [step(f"check.{s}.{n}", _check_errs(code, run / "check" / f"{s}.{n}.json", b), slots[s],
                        f'Read {HERE}/grid.md ("Checking"). Your claims: python3 {HERE}/health.py{cfg} claims {run} {s} {n}. '
                        f'Repo: {code}. Read the code, never run it. Write {run}/check/{s}.{n}.json and nothing else.')
                   for s in slots for n, b in enumerate(pack(claims(run, s)))]
        done = stage("check", all(checked)) and wheels
    (run / "run.json").write_text(json.dumps(meta, indent=1))
    if not done:
        return out
    board, failed = merge(run)
    if board is None:
        return f"done, not merged: {'; '.join(failed)}"
    return (f"done: {board['done']['passing']} of {board['done']['counted']} at B or better; {len(failed)} raw files failed; "
            f"{len(board['unruled'])} claims unruled")


def _lines(repo: str, files: list[str]) -> int:
    return sum(len((Path(repo) / f).read_bytes().splitlines()) for f in files if (Path(repo) / f).is_file())


def candidates(flags: list[dict], repo: str, ignore: list[str] = ()) -> list[dict]:
    """Scorer flags -> candidates: paths expanded to tracked files, flags sharing a file merged, lines counted here."""
    if not flags:
        return []
    tracked = [t for t in _git(repo, "ls-files").splitlines() if not any(fnmatch.fnmatch(t, g) for g in ignore)]
    groups: list[dict] = []
    for f in flags:
        files = {t for p in f["paths"] if isinstance(p, str)
                 for t in tracked if _under(t, p)}
        if not files:
            continue
        hit = [g for g in groups if g["files"] & files]
        merged = {"files": files.union(*(g["files"] for g in hit)),
                  "what": [str(f.get("what", ""))] + [w for g in hit for w in g["what"]]}
        groups = [g for g in groups if g not in hit] + [merged]
    return sorted(({"files": sorted(g["files"]), "lines": _lines(repo, sorted(g["files"])), "what": sorted(set(g["what"]))}
                   for g in groups), key=lambda c: -c["lines"])


def _num(v) -> int:
    m = re.search(r"\d+", str(v or ""))
    return int(m.group()) if m else 0


def _verdicts(slug: str) -> list[dict]:
    out = []
    for f in sorted((RUNS / slug).glob("*/wheels-checked.json")):
        try:
            out += [v for v in json.loads(f.read_text()) if isinstance(v, dict) and isinstance(v.get("files"), list) and v["files"]]
        except Exception:
            continue
    return out  # oldest first


def _checked(c: dict, slug: str) -> bool:
    return any(set(v["files"]) & set(c["files"]) and c["lines"] <= GROWN * _num(v.get("lines")) for v in _verdicts(slug))


def standing(slug: str, repo: str, top: int = 10) -> list[dict]:
    """Latest verdict per file wins; keep "replace" verdicts whose files all still exist, biggest first."""
    tracked, latest = set(_git(repo, "ls-files").splitlines()), {}
    for v in _verdicts(slug):
        for f in v["files"]:
            latest[f] = v
    alive = {id(v): v for v in latest.values() if v.get("verdict") == "replace" and set(v["files"]) <= tracked
             and all(latest[f] is v for f in v["files"])}
    return sorted(alive.values(), key=lambda v: -_num(v.get("linesDeleted")))[:top]


def wheels_md(items: list[dict]) -> str:
    return "\n".join(f"- **{v.get('library', '?')}** replaces {', '.join(v['files'][:3])}{' and more' if len(v['files']) > 3 else ''}"
                     f" (deletes about {v.get('linesDeleted', '?')} lines). {v.get('fit', '')} Migration: {v.get('migration', '?')}."
                     f" {v.get('link', '')}" for v in items)


def _moves(board: dict) -> list[str]:
    mv = board.get("moves") or {}
    if not mv.get("since"):
        return []
    changes = [f"{c['id']}: {c['previous']} -> {c['grade'] or '?'} ({c.get('reason', 'file changed')})"
               for c in board.get("criteria", []) if c.get("previous") and c.get("previous") != c.get("grade")]
    parts = [f"{mv[t]} {t}" for t in ("better", "worse", "carried") if mv.get(t)]
    return [f"Since {mv['since'][:10]}: {', '.join(parts) or 'no grade moved'}; passing {mv.get('passingBefore')} to "
            f"{board['done']['passing']}.", *changes, ""]


BATCH_NOTE = "One PR each. Batches in different areas may share a file: land those in turn."


def _single(c: dict) -> bool:
    """The letter rests on a yes only one scorer gave (merge's rule; older readings: only one scorer had a letter)."""
    return c["single"] if "single" in c else \
        bool(c.get("grade")) and not c.get("measured") and sum(1 for s in ("a", "b") if c.get(s) and c[s].get("grade")) == 1


def _order(c: dict):  # confirmed defects first
    return (not report.defect(c), not c["disputed"], c["grade"] is not None, -GRADES.index(c["grade"] or "A"), c["id"])


def render_md(board: dict, broad: str, wheels: str = "") -> str:
    angles = [g for g in ANGLES if any(g in cells for cells in board["cells"].values())]
    d = board["done"]
    lines = [f"# Codebase health: {board['slug']}", "",
             f"{board['startedAt'][:10]}, commit {board['sha'][:9]}{report.preview(board)}. "
             f"{d['passing']} of {d['counted']} criteria at B or better.", "", *_moves(board),
             *([report.LABELS["reworded"].format(ids=", ".join(board["reworded"])), ""]
               if board.get("reworded") else []),
             "| Area | Overall | " + " | ".join(a.capitalize() for a in angles) + " |",
             "|---|---|" + "---|" * len(angles)]
    for area, cells in board["cells"].items():
        lines.append(f"| {area} | **{board['areas'][area] or '?'}** | " + " | ".join(
            ("?" if g in cells and cells[g] is None else cells.get(g) or "·") for g in angles) + " |")
    lines += ["", "· doesn't apply, ? not assessed. Simplicity is shown but never counted.", ""]
    if board.get("drift"):
        lines += ["## Map drift", "", "The code moved under the map; the broad read proposes the re-map.", "",
                  *[f"- {d}" for d in board["drift"]], ""]
    if board.get("skipped"):
        lines += [f"Skipped, never scored: {', '.join(board['skipped'])}.", ""]
    lines += ["## Needs work", "", "Evidence and fixes per scorer: `scoreboard.json`.", ""]
    for c in sorted(board["criteria"], key=_order):
        if c["grade"] in ("A", "B") and not c["disputed"] and not report.defect(c):
            continue
        tag = f" ({report.LABELS['defect']})" if report.defect(c) else ""
        tag += " (disputed" + (", anchors unclear" if c["anchorsUnclear"] else "") + ")" if c["disputed"] else ""
        tag += f" (carried from {c['carried'][:10]})" if c.get("carried") else ""
        tag += " (one scorer)" if _single(c) else ""
        trend = f", was {c['previous']}" if c["previous"] and c["previous"] != c["grade"] else ""
        lines.append(f"- **{c['grade'] or '?'}** `{c['id']}`{tag}{trend}: {c['question']}")
        if c.get("reason") and c.get("previous") != c.get("grade"):
            lines.append(f"  - {c['reason']}")
        if c.get("measured"):
            cnt = "?" if c["measured"]["count"] is None else c["measured"]["count"]
            lines.append(f"  - Counted {cnt} with `{c['measured']['command']}` {c['measured']['error']}".rstrip())
        shown = [s for s in ("a", "b") if c[s]]
        if not c["disputed"]:  # settled: only the scorer whose grade stands
            shown = [s for s in shown if c[s]["grade"] == c["grade"]][:1] or shown[:1]
        lines += [f"  - {s.upper()} {c[s]['grade'] or '?'}: {c[s]['why']}" for s in shown]
        lines += [f"  - {report.LABELS['defect' if d['confirmed'] else 'defect_open']} ({d['slot'].upper()}): {d['harm']} ({d['file']})"
                  for d in c.get("defects") or []]
    if board.get("batches"):
        lines += ["", "## Fix batches", "", BATCH_NOTE, ""]
        lines += [f"- **{b['worst']}** {', '.join(f'`{i}`' for i in b['criteria'])} ({len(b['files'])} files)" for b in board["batches"]]
    if board["failed"] or board.get("unruled"):
        lines += ["", "## Not assessed", ""] + [f"- {f}" for f in board["failed"]]
        lines += [f"- {report.LABELS['unruled'].format(claim=u)}" for u in board.get("unruled") or []]
    if board.get("tierCounts"):
        lines += ["", *_tier_lines(board), ""]
    for title, text in (("Reinvented wheels", wheels), ("Broad read", broad)):
        if text.strip():
            lines += ["", f"## {title}", "", text.strip()]
    return "\n".join(lines) + "\n"


def _tier_lines(board: dict) -> list[str]:
    counts = board["tierCounts"]
    total = sum(counts.values())
    return ["; ".join(f"Tier {i}: {counts[k]}/{total} ({counts[k] / max(total, 1):.0%})" for i, k in enumerate(("measured", "probe", "llm"), 1)), *board.get("probeNotes", [])]


def render_html(board: dict, broad: str, swaps: list[dict] = (), run: Path | None = None) -> str:
    read = lambda name, default: json.loads((run / name).read_text()) if run and (run / name).exists() else default  # noqa: E731
    if board.get("tierCounts"):
        broad = "\n".join([broad, "", *_tier_lines(board)])
    return report.render(board, broad, list(swaps), read("conventions.json", []), read("map.json", {}).get("areas", []), ANGLES, _single)


def main(argv: list[str]) -> int:
    if "--config" in argv:
        idx = argv.index("--config")
        if idx + 1 >= len(argv):
            print("--config requires a path")
            return 2
        apply_config(argv[idx + 1])
        argv = argv[:idx] + argv[idx + 2:]
    cmd, rest = (argv[0], argv[1:]) if argv else ("", [])
    if cmd == "suggest":
        mapped, legacy_pair = None, None
        if rest:
            map_file = Path(rest[rest.index("--run") + 1]) / "map.json" if "--run" in rest[:-1] else Path(rest[0]) / "docs/health/map.json"
            if map_file.exists():
                mapped = json.loads(map_file.read_text())
                if scorer_errors(mapped.get("scorers")):
                    legacy_pair = "/".join(str(s.get("family", "?")) for s in mapped.get("scorers", []) if isinstance(s, dict))
                mapped["scorers"] = (json.loads((map_file.parent / "run.json").read_text()).get("scorers", mapped["scorers"]) if "--run" in rest else remembered(mapped))
        if mapped is not None:
            errors, _ = check(mapped, [])
            errors = [e for e in errors if not e.startswith("scorers:")]
            if errors:
                print("\n".join(errors))
                return 1
        status = _status()
        out = suggest(status, mapped)
        if legacy_pair is not None:
            out["notice"] = f"map pair {legacy_pair} is not in the current config; the re-map will replace it"
        if rest:  # the orchestrator's exact delegate, so no caller retypes it
            existing = rest[rest.index("--run") + 1] if "--run" in rest[:-1] else None
            rest = [x for i, x in enumerate(rest) if x != "--run" and (i == 0 or rest[i - 1] != "--run")]
            broad = rest[rest.index("--broad") + 1] if "--broad" in rest[:-1] else None
            opts = [x for i, x in enumerate(rest[1:], 1) if x != "--broad" and rest[i - 1] != "--broad"]
            values = {opts[i]: opts[i + 1] for i in range(len(opts) - 1) if opts[i].startswith("--")}
            if mapped is not None:
                if existing:
                    meta = json.loads((Path(existing) / "run.json").read_text())
                    cells = meta["chosen"]
                else:
                    repo = Path(rest[0])
                    ref = values.get("--ref", _default(repo))
                    tracked = (_git(repo, "ls-tree", "-r", "--name-only", ref) if "--ref" in values else _git(repo, "ls-files")).splitlines()
                    try:
                        cells = run_cells(mapped, values, tracked, repo, ref)
                    except ValueError as error:
                        print(str(error))
                        return 1
                out["pairs"] = pair_estimates(status, mapped, out["scorers"], [c for c in mapped["criteria"] if _cell(c) in cells])
            incremental = mapped is not None and _incremental(mapped["repo"], "--fresh" in opts, "--ref" in opts)
            broad = broad or ("no" if incremental or any(o in opts for o in ("--only", "--paths", "--since")) else "yes")
            started = f"Run already started: {existing}; skip step 2 and use that run. " if existing else ""
            prof_name = values.get("--profile")
            orch_entry = out["orchestratorBroad"] if broad == "yes" else out["orchestratorIncremental"]
            if prof_name:
                try:
                    prof = _profile(prof_name)
                except ValueError as error:
                    print(str(error))
                    return 1
                porch = (prof.get("orchestrator") or {}).get("broad" if broad == "yes" else "incremental") or (prof.get("orchestrator") if isinstance(prof.get("orchestrator"), dict) and "model" in prof.get("orchestrator", {}) else None)
                if porch:
                    spec = _pick_spec(porch, status)
                    orch_entry = spec and {"bucket": spec["bucket"], "target": _target(spec)}
            cfg_note = f" (config: {CONFIG_PATH})" if CONFIG_PATH else ""
            out["orchestrator"] = orch_entry and {
                "target": orch_entry["target"],
                "task": f'Read {HERE}/SKILL.md and run its "Orchestrator" section on {rest[0]} (bucket: {orch_entry["bucket"]}; '
                        f'start options: {" ".join(opts) or "none"}; broad: {broad}){cfg_note}. {started}Report back to thread <your thread id>.'}
        print(json.dumps(out, indent=1))
        return 0
    if cmd in ("check", "start") and rest:
        force, fresh = "--force" in rest, "--fresh" in rest
        rest = [a for a in rest if a not in ("--force", "--fresh")]
        flags = ("--only", "--skip", "--since", "--paths", "--ignore", "--ref", "--pair", "--profile")
        opts = {rest[i]: rest[i + 1] for i in range(len(rest) - 1)
                if cmd == "start" and rest[i] in flags and not rest[i + 1].startswith("-")}
        rest = [a for i, a in enumerate(rest) if a not in opts and (i == 0 or rest[i - 1] not in opts)]
        split = lambda k: _csv(opts, k)  # noqa: E731
        if not rest or any(a.startswith("-") for a in rest):
            print(__doc__)
            return 2
        if cmd == "check":  # the checkout as it is: used while writing a map, before pushing it
            repo = Path(_git(rest[0], "rev-parse", "--show-toplevel"))
            errs, drift = check(json.loads((repo / "docs/health/map.json").read_text()), _git(repo, "ls-files").splitlines())
            if not errs:
                results = clause_results(repo, [{**c, "checks": [k for k in c["checks"] if k.get("probe")]} for c in json.loads((repo / "docs/health/map.json").read_text())["criteria"] if "measured" not in c])
                errs += [f"{cid}.{k}: {r['error']}" for cid, ks in results.items() for k, r in ks.items() if r.get("error")]
            print("\n".join(errs + drift) or "map ok")
            return 1 if errs + drift else 0
        clone = Path(_git(rest[0], "rev-parse", "--path-format=absolute", "--git-common-dir")).parent
        subprocess.run(["git", "-C", str(clone), "fetch", "-q", "origin"], capture_output=True)  # offline: last fetched state
        main_ref, preview = _default(clone), "--ref" in opts
        ref = opts.get("--ref", main_ref)
        try:
            sha = _git(clone, "rev-parse", "--verify", f"{ref}^{{commit}}")
            m = _map_at(clone, sha)
        except (subprocess.CalledProcessError, json.JSONDecodeError):
            print(f"No commit or no docs/health/map.json at {ref}.")
            return 1
        prof_name = opts.get("--profile")
        prof = None
        try:
            if prof_name and "--pair" in opts:
                print("Do not combine --profile with --pair")
                return 1
            if prof_name:
                prof = _profile(prof_name)
                m["scorers"], _ = profile_scorers(prof_name)
            elif "--pair" in opts:
                m["scorers"] = pair(split("--pair"))
            else:
                m["scorers"] = remembered(m)
        except ValueError as error:
            print(str(error))
            return 1
        tracked = _git(clone, "ls-tree", "-r", "--name-only", sha).splitlines()
        errs, drift = check(m, tracked, split("--ignore"))
        if errs:
            print("\n".join(errs))
            return 1
        if drift:
            print("Map drift: re-map first.\n" + "\n".join(drift))
            return 1
        slug, status = m["repo"], _status(no_cache=True)
        home = RUNS / slug / ("previews" if preview else "")
        busy = _busy(home, ref if preview else None)
        if busy and not force:
            print(f"A run is still going: {busy}. Report this and stop; --force only on the owner's word.")
            return 1
        prev = _runs(slug)
        if _incremental(slug, fresh, preview):
            opts.setdefault("--since", "last")
        try:
            cells = run_cells(m, opts, tracked, clone, sha)
        except ValueError as error:
            print(str(error))
            return 1
        chosen = [c for c in m["criteria"] if _cell(c) in cells]
        score_areas = sorted({c["area"] for c in chosen if "measured" not in c})
        runner_spec = _pick_spec((prof or {}).get("runner") or CONFIG.get("runner"), status)
        default_bucket = (prof or {}).get("bucket") or (runner_spec["bucket"] if runner_spec else None)
        bucket = rest[1] if len(rest) > 1 else default_bucket
        skip_wheels = bool((prof or {}).get("skipWheels")) or _wheels_target(m["scorers"]) is None
        wheels_entry = None if skip_wheels else _wheels_target(m["scorers"])
        _prune(clone, slug)
        now = datetime.now(timezone.utc)
        run = home / now.strftime("%Y-%m-%d-%H%M%S%f")
        (run / "raw").mkdir(parents=True)
        (run / "check").mkdir()
        _git(clone, "worktree", "add", "-q", "--detach", str(run / "src"), sha)
        (run / "map.json").write_text(json.dumps(m, indent=1))
        try:
            own_map = preview and m != _map_at(clone, main_ref)
        except (subprocess.CalledProcessError, json.JSONDecodeError):
            own_map = preview
        command_cache = {}
        clauses = clause_results(run / "src", m["criteria"], m.get("setup"), command_cache, split("--ignore"))
        meta = {"slug": slug, "repo": str(clone), "src": str(run / "src"), "ref": ref, "preview": preview, "mapFromRef": own_map,
                "startedAt": now.isoformat(), "sha": sha, "bucket": bucket, "profile": prof_name, "scorers": m["scorers"],
                "runner": runner_spec and _target(runner_spec), "wheelsTarget": wheels_entry and wheels_entry["target"],
                "mapHash": _map_hash(run), "chosen": cells, "fresh": fresh, "skipWheels": skip_wheels,
                "ignore": split("--ignore"), "focus": split("--paths"), "drift": drift,
                "clauses": clauses, "measured": measure(run / "src", m["criteria"], command_cache)}
        last = latest(slug)
        incremental = opts.get("--since") == "last" and not fresh and not preview
        if incremental:
            pin_clauses(m, meta, clauses, last, run / "src")
        score_areas = meta["scoreAreas"] = sorted(_scored(m, set(cells), meta))
        unchanged = incremental and not score_areas and not prior_claims(m, meta) and all(
            last.get(c["id"], {}).get("sha") == sha and last[c["id"]].get("mapHash") == meta["mapHash"] and
            ((meta["measured"][c["id"]]["count"] is not None and measured_grade(c, meta["measured"][c["id"]]["count"]) == last[c["id"]].get("grade")) if "measured" in c else
             all(type(r.get("answer")) is bool and r["answer"] == last[c["id"]].get("checks", {}).get(k) for k, r in clauses[c["id"]].items())) for c in chosen)
        if unchanged:
            _git(clone, "worktree", "remove", "--force", str(run / "src"))
            shutil.rmtree(run)
            print("nothing changed; 0 tokens")
            return 0
        short = preflight(m, status, json.loads((prev[-1] / "scoreboard.json").read_text()) if prev else None, bucket, len(score_areas))
        if short and (score_areas or prior_claims(m, meta)):
            _git(clone, "worktree", "remove", "--force", str(run / "src"))
            shutil.rmtree(run)
            print("Not enough quota to finish, nothing started:\n" + "\n".join(short))
            return 1
        buckets = {s["bucket"] for s in m["scorers"]} | ({bucket} if bucket else set())
        meta["quota"] = {"before": {b: status[b]["remainingPercent"] for b in buckets if b in status}}
        (run / "run.json").write_text(json.dumps(meta, indent=1))
        print(run)
        return 0
    if cmd == "inbox" and len(rest) == 1:
        print(json.dumps(inbox(rest[0]), indent=1))
        return 0
    if cmd == "promote" and len(rest) in (1, 2):
        proposals = json.loads(Path(rest[1]).read_text()) if len(rest) == 2 else None
        print(json.dumps(promotions(Path(rest[0]), proposals), indent=1))
        return 0
    if cmd == "tasks" and rest:  # every delegate's exact text, so nobody retypes a template or a model
        run = Path(rest[0])
        meta = json.loads((run / "run.json").read_text())
        runner = meta.get("runner") or _target(_normalize_spec(CONFIG["runner"]))
        cfg = _cfg_flag()
        print(json.dumps({"runner": {"target": runner,
                                     "task": f'Run {HERE}/SKILL.md "Runner" for {run}{cfg}. '
                                             f'Fan out one delegate per printed entry, using each entry\'s exact target. '
                                             f'Do not score or check a cell yourself.'}}, indent=1))
        return 0
    if cmd == "next" and rest:
        got = next_(Path(rest[0]).absolute(), rest[1:])
        print(got if isinstance(got, str) else json.dumps(got, indent=1))
        return 0
    if cmd == "state" and rest:
        sel = [x for x in (rest[1].split(",") if len(rest) > 1 else []) if x]
        maps = sorted((RUNS / rest[0]).glob("*/map.json"))
        live = {c["id"] for c in json.loads(maps[-1].read_text())["criteria"]} if maps else None
        rows = latest(rest[0]).values()
        retired = [r for r in rows if live is not None and r["id"] not in live]
        for r in sorted((r for r in rows if r not in retired), key=lambda r: r["id"]):
            if not sel or any(x in (r["id"], r["area"], r["angle"], f"{r['area']}.{r['angle']}") for x in sel):
                scorers = [s for s in r.get("scorers", []) if (r.get(s.get("slot")) or {}).get("grade")] if _single(r) else r.get("scorers", [])
                models = "measured" if r.get("measured") else "+".join(str(s.get("model") or s.get("target", {}).get("model")) for s in scorers) + (" (one scorer)" if _single(r) else "")
                print(f"{r['grade'] or '?'}  {r['id']}  {r['at'][:16]}  run {r['run']}  {r['sha'][:9]}  {models}")
        if retired:
            print(f"({len(retired)} retired criteria, not in the latest map, hidden)")
        return 0
    if cmd == "runs" and rest:
        for p in sorted((RUNS / rest[0]).glob("*/run.json")):
            meta = json.loads(p.read_text())
            models = [(s.get("target") or {}).get("model") for s in _load(p.parent)[0]["scorers"]]
            board = p.parent / "scoreboard.json"
            d = json.loads(board.read_text())["done"] if board.exists() else None
            done = f"{d['passing']}/{d['counted']} at B+" if d else "not merged"
            print(f"{p.parent.name}  {meta['sha'][:9]}  {meta['repo']}  cells {len(meta.get('chosen', []))}"
                  f"  ignore {','.join(meta.get('ignore') or []) or '-'}  {'+'.join(map(str, models))}  {done}")
        return 0
    if cmd == "conventions" and rest:
        conv = json.loads((Path(rest[0]) / "conventions.json").read_text())
        for kind in sorted({k for c in conv for k in c["kinds"]}):
            print(f"## {kind}")
            for c in conv:
                if kind in c["kinds"]:
                    print(f"- {c['area']} ({c['slot']}) {c['topic']}: {c['rule']}" + (f" e.g. {c['examples']}" if c["examples"] else ""))
        return 0
    if cmd == "brief" and len(rest) == 3:  # a scorer reads this, never the whole map
        run, area = Path(rest[0]), rest[1]
        m, meta, _ = _load(run)
        by_area = _scored(m, _chosen(m, meta), meta)
        if area not in by_area:
            print(f"unknown scored area: {area} (areas {sorted(by_area)})")
            return 1
        print(json.dumps({"area": next(a for a in m["areas"] if a["key"] == area), "areas": m["areas"],  # repo grades the split
                          "ignore": meta.get("ignore", []), "focus": meta.get("focus", []),
                          "scopeFiles": scope_files(m, meta, area, _code(meta)),
                          "criteria": [{**{k: c[k] for k in ("id", "angle", "question", "labels")},
                                        "checks": [{**k, **meta.get("clauses", {}).get(c["id"], {}).get(k["id"], {})} for k in c["checks"]]} for c in by_area[area]],
                          "knownDefects": [d for c in by_area[area] for d in meta.get("knownDefects", {}).get(c["id"], [])]}, indent=1))
        return 0
    if cmd == "raw" and len(rest) == 2:  # a scorer (or a checker batch: check.<slot>.<n>) checks its own file before ending
        run, parts = Path(rest[0]), rest[1].split(".")
        if len(parts) < 2 or not all(parts):
            print(__doc__)
            return 2
        m, meta, code = _load(run)
        by_area, slots = _scored(m, _chosen(m, meta), meta), {s["slot"] for s in m["scorers"]}
        if parts[0] == "prior" and len(parts) == 3 and parts[1] == "a" and parts[2].isdigit() and int(parts[2]) < len(bs := pack(prior_claims(m, meta))):
            errs = _check_errs(code, run / "check" / f"prior.a.{parts[2]}.json", bs[int(parts[2])])
        elif parts[0] == "check" and len(parts) == 3 and parts[1] in slots and parts[2].isdigit() \
                and int(parts[2]) < len(bs := pack(claims(run, parts[1]))):
            errs = _check_errs(code, run / "check" / f"{parts[1]}.{parts[2]}.json", bs[int(parts[2])])
        elif len(parts) == 2 and parts[0] in by_area and parts[1] in slots:
            errs = _raw_errs(run, parts[0], parts[1], by_area[parts[0]], code)
        else:
            print(f"unknown scored area, slot or batch: {rest[1]} (expected <area>.<slot> or check.<slot>.<n>; "
                  f"areas {sorted(by_area)}, slots {sorted(slots)})")
            return 1
        print("\n".join(errs) or "ok")
        return 1 if errs else 0
    if cmd == "claims" and len(rest) in (2, 3):  # a checker's brief: one batch of the other model's claims to rule on
        cl = prior_claims(*_load(Path(rest[0]))[:2]) if rest[1] == "prior" else claims(Path(rest[0]), rest[1])
        cl = pack(cl)[int(rest[2])] if len(rest) == 3 else cl
        print(json.dumps(cl, indent=1))
        return 0
    if cmd == "compare" and len(rest) == 2:  # the repeat-run check: same code scored twice
        boards = [{c["id"]: legacy(c) for c in json.loads((Path(r) / "scoreboard.json").read_text())["criteria"]} for r in rest]
        common = sorted(i for i in boards[0] if i in boards[1] and not any(b[i].get("carried") for b in boards))
        gap = {i: abs(GRADES.index(boards[0][i]["grade"]) - GRADES.index(boards[1][i]["grade"]))
               for i in common if all(b[i]["grade"] for b in boards)}  # the rest are unknown in a run: counted apart
        for name in sorted({boards[0][i]["area"] for i in common}) + ["all"]:
            ids = [i for i in common if name in (boards[0][i]["area"], "all")]
            gaps = [gap[i] for i in ids if i in gap]
            n = len(gaps) or 1
            print(f"{name}: {len(gaps)} criteria, {sum(v == 0 for v in gaps) / n:.0%} same, "
                  f"{sum(v <= 1 for v in gaps) / n:.0%} within one, {sum(v >= 2 for v in gaps)} swings of 2+, "
                  f"{len(ids) - len(gaps)} unknown")
        for i in sorted(i for i, v in gap.items() if v >= 2):
            print(f"  {i}: {boards[0][i]['grade']} vs {boards[1][i]['grade']}")
        say = {True: "yes", False: "no", None: "?"}
        ans = lambda c, s, k: ((c.get(s) or {}).get("answers") or {}).get(k)  # noqa: E731
        flips = [(i, k, [s for s in "ab" if ans(boards[0][i], s, k) != ans(boards[1][i], s, k)] or ["rulings"])
                 for i in common for k in boards[0][i].get("checks") or {}
                 if boards[0][i]["checks"][k] != (boards[1][i].get("checks") or {}).get(k)]
        print(f"clause flips: {len(flips)}")
        for i, k, who in flips:
            print(f"  {i}|{k}: {say[boards[0][i]['checks'][k]]} vs {say[(boards[1][i].get('checks') or {}).get(k)]}, flipped: {', '.join(who)}")
        return 0
    if cmd == "merge" and rest:
        board, failed = merge(Path(rest[0]))
        if board is None:
            print("\n".join(failed))
            return 1
        print(f"{board['done']['passing']} of {board['done']['counted']} at B or better; {len(failed)} raw files failed; "
              f"{len(board['unruled'])} claims unruled")
        return 0
    if cmd == "wheels" and rest:
        board = json.loads((Path(rest[0]) / "scoreboard.json").read_text())
        print(wheels_md(standing(board["slug"], _code(board))) or "No standing library swaps.")
        return 0
    if cmd == "render" and rest:
        run = Path(rest[0])
        board = json.loads((run / "scoreboard.json").read_text())
        broad = (run / "broad.md").read_text() if (run / "broad.md").exists() else ""
        swaps = standing(board["slug"], _code(board))
        wheels = wheels_md(swaps)
        status = _status(no_cache=True)
        board["quota"]["after"] = {b: status[b]["remainingPercent"] for b in board["quota"]["before"] if b in status}
        (run / "scoreboard.json").write_text(json.dumps(board, indent=1))
        (run / "report.md").write_text(render_md(board, broad, wheels))
        (run / "report.html").write_text(render_html(board, broad, swaps, run))
        if board.get("src") and Path(board["src"]).is_dir():  # the snapshot is done with
            subprocess.run(["git", "-C", board["repo"], "worktree", "remove", "--force", board["src"]], capture_output=True)
        print(run / "report.html")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
