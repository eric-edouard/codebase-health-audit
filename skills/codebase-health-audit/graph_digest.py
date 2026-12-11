#!/usr/bin/env python3
"""Optional graph digest for the mapper and broad read: cross-area import pointers from a Graphify graph.

usage: graph_digest.py <repo> <sha> <map.json> <graph.json>   (builds graph.json from a git archive if missing)
       graph_digest.py --selftest
Pointers only: never a grade, never shown to scorers. Languages whose import lines don't name their targets are
"not judged". Stdlib only, deterministic output (sorted, no clustering, no timestamps).
"""
import fnmatch, json, os, re, shutil, subprocess, sys, tempfile, collections as C

EDGES = {"imports", "imports_from", "re_exports"}
TEST = re.compile(r"test|spec|fixture|mock|e2e", re.I)
TRUST, MIN_PAIRS, MAX_LINES = 0.8, 30, 40


def ext(f):
    return os.path.splitext(f)[1] or "(none)"


def sccs(adj):
    """Strongly connected components with 2+ nodes (iterative Tarjan, sorted input)."""
    index, low, on, stack, out, n = {}, {}, set(), [], [], 0
    for root in sorted(adj):
        if root in index:
            continue
        work = [(root, iter(sorted(adj.get(root, ()))))]
        index[root] = low[root] = n; n += 1; stack.append(root); on.add(root)
        while work:
            v, it = work[-1]
            w = next(it, None)
            if w is not None:
                if w not in index:
                    index[w] = low[w] = n; n += 1; stack.append(w); on.add(w)
                    work.append((w, iter(sorted(adj.get(w, ())))))
                elif w in on:
                    low[v] = min(low[v], index[w])
                continue
            work.pop()
            if work:
                low[work[-1][0]] = min(low[work[-1][0]], low[v])
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop(); on.discard(w); comp.append(w)
                    if w == v:
                        break
                if len(comp) > 1:
                    out.append(sorted(comp))
    return out


def digest(pairs, source, files, areas, exclude, head, min_pairs=MIN_PAIRS):
    """pairs: {(src, dst): line}; source(path) -> text; files: tracked paths; areas: [(key, globs)]."""
    def area(f):
        if any(fnmatch.fnmatch(f, x) for x in exclude):
            return None
        return next((k for k, globs in areas if any(fnmatch.fnmatch(f, g) for g in globs)), None)
    tests = sum(1 for a, b in pairs if TEST.search(a) or TEST.search(b))
    kept = {p: l for p, l in pairs.items() if not (TEST.search(p[0]) or TEST.search(p[1])) and area(p[0]) and area(p[1])}
    hit, seen = C.Counter(), C.Counter()
    for (a, b), line in kept.items():
        lines = source(a).splitlines()[max(line - 1, 0):line + 11]
        stem, parent = os.path.splitext(os.path.basename(b))[0], os.path.basename(os.path.dirname(b))
        seen[ext(a)] += 1
        named = re.compile(r"\b(%s)\b" % "|".join(re.escape(w) for w in (stem, parent) if w))
        hit[ext(a)] += any(named.search(l) for l in lines)
    judged = {e for e in seen if seen[e] >= min_pairs and hit[e] / seen[e] >= TRUST}
    trusted = sorted(p for p in kept if ext(p[0]) in judged and ext(p[1]) in judged)
    out = [f"graph digest: {head}; {len(files)} files, {len(kept)} import pairs kept, {tests} test pairs dropped",
           "pointers only: open the example files; only what the code confirms counts"]
    for e in sorted(seen, key=lambda e: (-seen[e], e))[:6]:
        verdict = "judged" if e in judged else ("too few" if seen[e] < min_pairs else "not judged")
        out.append(f"  {e}: {hit[e]}/{seen[e]} import lines name their target = {verdict}")
    by_area = C.defaultdict(list)
    for f in files:
        if area(f):
            by_area[area(f)].append(f)
    blind = sorted(k for k, fs in by_area.items() if sum(ext(f) in judged for f in fs) * 2 < len(fs))
    if blind:
        out.append("not judged (silence is not clean): " + ", ".join(blind))
    cross = C.defaultdict(list)
    for a, b in trusted:
        if area(a) != area(b):
            cross[(area(a), area(b))].append((a, b))
    def targets(k):
        return len({b for _, b in cross.get(k, [])})
    two_way = sorted(((x, y) for x, y in cross if x < y and (y, x) in cross and min(targets((x, y)), targets((y, x))) >= 2),
                     key=lambda k: (-min(targets(k), targets(k[::-1])), k))
    out.append(f"two-way area pairs ({len(two_way)}; ranked by distinct targets on the weaker side):")
    for x, y in two_way[:6]:
        out.append(f"  {x} <-> {y}: {len(cross[(x, y)])} pairs/{targets((x, y))} targets vs "
                   f"{len(cross[(y, x)])}/{targets((y, x))}")
        out.append(f"    e.g. {' -> '.join(cross[(x, y)][0])} | {' -> '.join(cross[(y, x)][0])}")
    adj = C.defaultdict(set)
    for a, b in trusted:
        adj[a].add(b)
    groups = sorted(sccs(adj), key=lambda c: (-len(c), c))
    out.append(f"import cycles ({len(groups)}):")
    for c in groups[:4]:
        out.append(f"  {len(c)} files, areas {', '.join(sorted({area(f) for f in c}))}: {', '.join(c[:3])}")
    one_way = sorted((k for k in cross if k[::-1] not in cross), key=lambda k: (-targets(k), k))
    out.append("widest one-way reaches:")
    for k in one_way[:5]:
        out.append(f"  {k[0]} -> {k[1]}: {len(cross[k])} pairs, {targets(k)} targets")
    return "\n".join(out[:MAX_LINES])


def load(repo, sha, map_path, graph_path):
    m = json.load(open(map_path))
    if not os.path.exists(graph_path):
        tmp = tempfile.mkdtemp()
        try:
            arc = subprocess.run(["git", "-C", repo, "archive", sha], capture_output=True, check=True).stdout
            subprocess.run(["tar", "-x", "-C", tmp], input=arc, check=True)
            subprocess.run(["graphify", "update", "."], cwd=tmp, capture_output=True, check=True)
            shutil.copy(os.path.join(tmp, "graphify-out", "graph.json"), graph_path)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    g = json.load(open(graph_path))
    file_of = {n["id"]: n.get("source_file") for n in g["nodes"]}
    pairs = {}
    for e in g.get("links", g.get("edges", [])):
        a, b = file_of.get(e["source"]), file_of.get(e["target"])
        if e.get("relation") in EDGES and a and b and a != b:
            line = int(re.sub(r"\D", "", e.get("source_location") or "") or 1)
            pairs[(a, b)] = min(pairs.get((a, b), line), line)
    files = subprocess.run(["git", "-C", repo, "ls-tree", "-r", "--name-only", sha],
                           capture_output=True, text=True, check=True).stdout.splitlines()
    cache = {}
    def source(f):
        if f not in cache:
            r = subprocess.run(["git", "-C", repo, "show", f"{sha}:{f}"], capture_output=True)
            cache[f] = r.stdout.decode("utf-8", "replace")
        return cache[f]
    ver = subprocess.run(["graphify", "--version"], capture_output=True, text=True).stdout.strip() or "graphify ?"
    areas = [(a["key"], a.get("scope", [])) for a in m["areas"] if a.get("scope")]
    return digest(pairs, source, files, areas, m.get("exclude", []), f"{ver} @ {sha[:12]}")


def selftest():
    src = {"a/x.ts": "import { y } from '../b/y'", "b/y.ts": "import { x } from '../a/x'",
           "a/z.ts": "import { w } from '../b/w'", "b/w.ts": "import { z } from '../a/z'",
           "a/scan.sw": "import Foundation", "b/talk.sw": "import Foundation"}
    pairs = {("a/x.ts", "b/y.ts"): 1, ("b/y.ts", "a/x.ts"): 1, ("a/z.ts", "b/w.ts"): 1, ("b/w.ts", "a/z.ts"): 1,
             ("a/scan.sw", "b/talk.sw"): 1, ("a/x.ts", "a/x.test.ts"): 1}
    run = lambda: digest(pairs, src.get, sorted(src), [("a", ["a/*"]), ("b", ["b/*"])], [], "selftest", min_pairs=1)
    out = run()
    assert out == run(), "output must be byte-identical across runs"
    assert ".ts: 4/4 import lines name their target = judged" in out, out
    assert ".sw: 0/1 import lines name their target = not judged" in out, out
    assert "a <-> b: 2 pairs/2 targets vs 2/2" in out, out
    assert "import cycles (2):" in out and "1 test pairs dropped" in out, out
    print("selftest ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--selftest"]:
        selftest()
    elif len(sys.argv) == 5:
        print(load(*sys.argv[1:]))
    else:
        sys.exit(__doc__)
