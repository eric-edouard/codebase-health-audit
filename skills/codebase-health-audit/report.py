"""codebase-health-audit HTML report: the grade grid as the map, one section per area, one per cross-area finding."""
from __future__ import annotations

import fnmatch
import html
import re

esc = html.escape

# Every word the reader sees, in one place.
LABELS = {
    "score": "{passing} of {counted} criteria pass (B or better)",
    "meta": "Scored {date} at commit {sha}",
    "preview": ". Preview of {ref}, not saved to history",
    "own_map": ", graded with this branch's rules instead of main's",
    "reworded": "Reworded since the last grade, so the trend starts fresh: {ids}.",
    "filter": "Filter criteria",
    "only_disputed": "Disputed only",
    "show_passing": "Show passing",
    "overview": "Grade grid",
    "areas": "Areas",
    "across": "Across areas",
    "legend": "A best, B pass, C partial, D mostly missing, E absent. Striped: not assessed. Dot: doesn't apply. Simplicity is shown, not counted.",
    "conventions": "Area conventions",
    "swaps": "Library swaps",
    "swaps_intro": "Custom code a maintained library handles better, verified by web search.",
    "batches": "Fix batches",
    "batches_intro": "One pull request per batch. If batches across areas touch the same file, merge them one at a time.",
    "drift": "Map drift",
    "drift_intro": "Files no longer match the repo map; the broad read suggests updates.",
    "failed": "Not assessed",
    "unruled": "Not checked by the other model: {claim}",
    "skipped": "Skipped (never scored): {areas}.",
    "disputed": "Disputed",
    "unclear": "Disagreed twice",
    "single": "One scorer",
    "was": "Was {g}",
    "carried": "Reused from {d}",
    "scorer": "Scorer {s}",
    "fix": "Fix",
    "defect": "Confirmed issue, both models",
    "defect_open": "Unconfirmed issue, one model",
    "counted": "Counted {n} with",
    "owns": "Owns",
    "deletes": "removes about {n} lines",
    "migration": "Migration",
    "files": "{n} files",
    "no_match": "No matching criteria.",
}


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def _md(text: str) -> str:
    inline = lambda s: re.sub(r"`([^`]+)`", r"<code>\1</code>", re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", esc(s)))  # noqa: E731
    out, tag, buf = [], None, []

    def flush():
        if buf:
            out.append(f"<li>{inline(' '.join(buf))}</li>" if tag in ("ul", "ol") else f"<p>{inline(' '.join(buf))}</p>")
            buf.clear()

    def close_list():
        nonlocal tag
        flush()
        if tag in ("ul", "ol"):
            out.append(f"</{tag}>")
            tag = None

    for raw in text.strip().splitlines():
        s = raw.strip()
        if not s:
            close_list()
            continue
        if s.startswith("#"):
            close_list()
            out.append(f"<h4>{inline(s.lstrip('#').strip())}</h4>")
        elif s.startswith(("- ", "* ")):
            flush()
            if tag != "ul":
                close_list()
                out.append("<ul>")
                tag = "ul"
            buf.append(s[2:].strip())
        elif re.match(r"^\d+\.\s+", s):
            flush()
            if tag != "ol":
                close_list()
                out.append("<ol>")
                tag = "ol"
            buf.append(re.sub(r"^\d+\.\s+", "", s))
        else:
            buf.append(s)
    close_list()
    return "".join(out)


def _broad_sections(broad: str) -> list[tuple[str, str, str]]:
    """broad.md split on its `## ` headings: each becomes its own section in the rail."""
    parts = re.split(r"^## +(.+)$", broad, flags=re.M)
    raw = [(parts[i].strip(), parts[i + 1]) for i in range(1, len(parts) - 1, 2) if parts[i + 1].strip()]
    if not raw and broad.strip():
        m = re.match(r"^\s*# +(.+?)\s*(?:\n(.*))?$", broad, flags=re.S)
        raw = [(m.group(1).strip(), m.group(2) or "")] if m and (m.group(2) or "").strip() else [(LABELS["across"], broad)]
    seen: dict[str, int] = {}
    out = []
    for title, body in raw:
        base = _slug(title) or "section"
        n = seen.get(base, 0) + 1
        seen[base] = n
        out.append((f"broad-{base}" if n == 1 else f"broad-{base}-{n}", title, body))
    return out


def _pill(g, cls="pill") -> str:
    return f'<span class="{cls} {"g" + g if g else "q"}">{g or "?"}</span>'


def defect(c: dict) -> bool:
    return any(d.get("confirmed") for d in c.get("defects") or [])


def _crit(c: dict, single: bool) -> str:
    g, L = c["grade"], LABELS
    flags = [L["defect"]] if defect(c) else []
    flags += [L["disputed"]] if c["disputed"] else []
    flags += [L["unclear"]] if c.get("anchorsUnclear") else []
    flags += [L["single"]] if single else []
    flags += [L["was"].format(g=c["previous"])] if c.get("previous") and c["previous"] != g else []
    flags += [L["carried"].format(d=c["carried"][:10])] if c.get("carried") else []
    body = []
    for s in ("a", "b"):
        x = c.get(s)
        if not x:
            continue
        body.append(f'<div class="sc"><p>{_pill(x["grade"], "pill sm")} <b>{L["scorer"].format(s=s.upper())}</b> {esc(x.get("why") or "")}</p>'
                    + (f'<p class="ev">{esc(x["evidence"])}</p>' if x.get("evidence") else "")
                    + (f'<p class="fix"><b>{L["fix"]}:</b> {esc(x["fix"])}</p>' if x.get("fix") else "") + "</div>")
    body += [f'<div class="sc"><p><b>{(L["defect"] if d["confirmed"] else L["defect_open"])}</b> ({esc(d["slot"].upper())}) {esc(d["harm"])}</p>'
             f'<p class="ev">{esc(d["file"])}</p></div>' for d in c.get("defects") or []]
    if c.get("reason") and c.get("previous") != c.get("grade"):
        body.append(f'<p class="ev">{esc(c["reason"])}</p>')
    if c.get("measured"):
        n = c["measured"]["count"]
        body.append(f'<div class="sc"><p>{L["counted"].format(n="?" if n is None else n)} <code>{esc(c["measured"]["command"])}</code> '
                    f'{esc(c["measured"]["error"])}</p></div>')
    text = esc(f'{c["id"]} {c["question"]} {" ".join((c.get(s) or {}).get("why") or "" for s in "ab")}'.lower())
    flag_html = "".join(f'<span class="flag">{esc(f)}</span>' for f in flags)
    return (f'<details class="crit" data-text="{text}" data-disputed="{int(bool(c["disputed"]))}" '
            f'data-pass="{int(g in ("A", "B") and not c["disputed"] and not defect(c))}"><summary>{_pill(g)}<span class="q-t">{esc(c["question"])}'
            f'<span class="id">{esc(c["id"])}</span>{flag_html}</span></summary>'
            + "".join(body) + "</details>")


def _swap(v: dict) -> str:
    L = LABELS
    files = v["files"]
    deleted = "?" if v.get("linesDeleted") is None else str(v["linesDeleted"])
    link = str(v.get("link") or "").strip()
    link_html = (f'<p><a href="{esc(link)}">{esc(link)}</a></p>' if link.startswith(("http://", "https://"))
                 else f'<p>{esc(link)}</p>' if link else "")
    return (f'<li class="swap"><p><b>{esc(str(v.get("library") or "?"))}</b> '
            f'<span class="mute">{esc(L["deletes"].format(n=deleted))}</span></p>'
            f'<p class="ev">{esc(", ".join(files[:4]))}{" …" if len(files) > 4 else ""}</p>'
            f'<p>{esc(str(v.get("fit") or ""))}</p><p><b>{L["migration"]}:</b> {esc(str(v.get("migration") or "?"))}</p>'
            + link_html + "</li>")


def render(board: dict, broad: str, swaps: list[dict], conventions: list[dict], areas: list[dict], angles_all: tuple,
           single) -> str:
    L, d = LABELS, board["done"]
    angles = [g for g in angles_all if any(g in cells for cells in board["cells"].values())]
    meta = {a["key"]: a for a in areas}
    by_area: dict[str, list[dict]] = {}
    for c in board["criteria"]:
        by_area.setdefault(c["area"], []).append(c)
    order = list(board["cells"])

    # Rail
    broad_secs = _broad_sections(broad)
    across = [(sid, t) for sid, t, _ in broad_secs]
    across += [(i, L[k]) for i, k, on in (("swaps", "swaps", swaps), ("batches", "batches", board.get("batches")),
                                         ("drift", "drift", board.get("drift")), ("failed", "failed", board["failed"] or board.get("unruled"))) if on]
    rail = (f'<a href="#top" class="r-top">{L["overview"]}</a>'
            + (f'<p class="r-h">{L["areas"]}</p>'
               + "".join(f'<a href="#area-{esc(a)}">{_pill(board["areas"][a], "pill sm")}{esc(a)}</a>' for a in order) if order else "")
            + (f'<p class="r-h">{L["across"]}</p>' + "".join(f'<a href="#{i}">{esc(t)}</a>' for i, t in across) if across else ""))

    # Grid: tiles jump to the cell inside its area
    head = "".join(f"<th>{esc(g)}</th>" for g in angles)
    rows = []
    for a in order:
        cells = board["cells"][a]
        tds = "".join(
            '<td class="na">·</td>' if g not in cells else
            f'<td><a class="t {"g" + cells[g] if cells[g] else "q"}" href="#cell-{esc(a)}-{g}" title="{esc(a)} {g}">{cells[g] or "?"}</a></td>'
            for g in angles)
        rows.append(f'<tr><th class="an"><a href="#area-{esc(a)}">{esc(a)}</a></th>'
                    f'<td><a class="t big {"g" + board["areas"][a] if board["areas"][a] else "q"}" href="#area-{esc(a)}">'
                    f'{board["areas"][a] or "?"}</a></td>{tds}</tr>')
    dist = {g: sum(1 for c in board["criteria"] if c["grade"] == g and c.get("counted")) for g in "ABCDE"}
    total = sum(dist.values()) or 1
    bar = "".join(f'<span class="g{g}" style="flex:{n}" title="{n} {g}">{g if n / total > .04 else ""}</span>' for g, n in dist.items() if n)

    # Areas
    sections = []
    for a in order:
        cs = by_area.get(a, [])
        info = meta.get(a, {})
        groups = []
        for g in angles:
            here = sorted((c for c in cs if c["angle"] == g), key=lambda c: (not defect(c), c["grade"] in ("A", "B"), -"ABCDE?".index(c["grade"] or "?")))
            if here:
                groups.append(f'<div class="angle" id="cell-{esc(a)}-{g}"><h4>{_pill(board["cells"][a].get(g), "pill sm")}{esc(g)}</h4>'
                              + "".join(_crit(c, single(c)) for c in here) + "</div>")
        conv = [c for c in conventions if c["area"] == a]
        conv_html = ""
        if conv:
            topics: dict[str, list[dict]] = {}
            for c in conv:
                topics.setdefault(c["topic"], []).append(c)
            conv_html = (f'<details class="block"><summary><h3>{L["conventions"]}</h3><span class="mute">{len(conv)}</span></summary><dl>'
                         + "".join(f'<dt>{esc(t)}</dt>' + "".join(f'<dd><span class="mute">{esc(x["slot"].upper())}</span> {esc(x["rule"])}</dd>' for x in xs)
                                   for t, xs in topics.items()) + "</dl></details>")
        scope = info.get("scope", [])
        mine = [v for v in swaps if any(fnmatch.fnmatch(f, s) for f in v["files"] for s in scope)]
        swap_html = (f'<div class="block"><h3>{L["swaps"]}</h3><ul class="swaps">{"".join(_swap(v) for v in mine)}</ul></div>' if mine else "")
        kinds = ", ".join(info.get("kinds") or [])
        owns = f'<p class="mute">{L["owns"]}: {esc(", ".join(info["owns"]))}</p>' if info.get("owns") else ""
        sections.append(f'<section class="area" id="area-{esc(a)}"><header>{_pill(board["areas"][a], "pill lg")}<div><h2>{esc(a)}</h2>'
                        f'<p class="mute">{esc(kinds)}</p>{owns}</div></header>{"".join(groups)}{conv_html}{swap_html}</section>')

    # Across areas
    across_html = "".join(f'<section class="across" id="{sid}"><h2>{esc(t)}</h2>{_md(body)}</section>' for sid, t, body in broad_secs)
    if swaps:
        across_html += f'<section class="across" id="swaps"><h2>{L["swaps"]}</h2><p class="mute">{L["swaps_intro"]}</p><ul class="swaps">{"".join(_swap(v) for v in swaps)}</ul></section>'
    if board.get("batches"):
        batch_link = lambda i: f'<a href="#cell-{esc(i.split(".")[0])}-{esc(i.split(".")[1])}"><code>{esc(i)}</code></a>'  # noqa: E731
        across_html += (f'<section class="across" id="batches"><h2>{L["batches"]}</h2><p class="mute">{L["batches_intro"]}</p><ol class="batches">'
                        + "".join(f'<li>{_pill(b["worst"], "pill sm")} {" ".join(batch_link(i) for i in b["criteria"])}'
                                  f' <span class="mute">{L["files"].format(n=len(b["files"]))}</span></li>' for b in board["batches"]) + "</ol></section>")
    if board.get("drift"):
        across_html += f'<section class="across" id="drift"><h2>{L["drift"]}</h2><p class="mute">{L["drift_intro"]}</p><ul>{"".join(f"<li><code>{esc(x)}</code></li>" for x in board["drift"])}</ul></section>'
    if board["failed"] or board.get("unruled"):
        items = [*board["failed"], *(L["unruled"].format(claim=u) for u in board.get("unruled") or [])]
        across_html += f'<section class="across" id="failed"><h2>{L["failed"]}</h2><ul>{"".join(f"<li>{esc(x)}</li>" for x in items)}</ul></section>'

    skipped = f'<p class="mute">{L["skipped"].format(areas=esc(", ".join(board["skipped"])))}</p>' if board.get("skipped") else ""
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(board['slug'])} health</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;600;800&family=Spline+Sans+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>{CSS}</style></head><body>
<nav class="rail" aria-label="Sections">{rail}</nav>
<main>
<header class="hero" id="top"><h1>{esc(board['slug'])}</h1>
<p class="score">{L["score"].format(passing=d["passing"], counted=d["counted"])}</p>
<p class="mute">{L["meta"].format(date=board['startedAt'][:10], sha=board['sha'][:9])}{esc(preview(board))}</p>{_reworded(board)}
<div class="bar" aria-hidden="true">{bar}</div>{skipped}</header>
<section class="overview"><div class="grid"><table><tr><th></th><th></th>{head}</tr>{"".join(rows)}</table></div>
<p class="legend">{L["legend"]}</p></section>
<div class="tools"><input type="search" id="q" placeholder="{L["filter"]}" aria-label="{L["filter"]}">
<label><input type="checkbox" id="disp"> {L["only_disputed"]}</label><label><input type="checkbox" id="pass"> {L["show_passing"]}</label>
<span id="none" class="mute" hidden>{L["no_match"]}</span></div>
{"".join(sections)}
{across_html}
</main><script>{JS}</script></body></html>
"""


def preview(board: dict) -> str:
    """Plain text (the Markdown report uses it too)."""
    L = LABELS
    if not board.get("preview"):
        return ""
    return L["preview"].format(ref=board["ref"]) + (L["own_map"] if board.get("mapFromRef") else "")


def _reworded(board: dict) -> str:
    L = LABELS
    ids = board.get("reworded") or []
    return f'<p class="mute">{esc(L["reworded"].format(ids=", ".join(ids)))}</p>' if ids else ""


CSS = """
:root{--paper:#e9edf1;--sheet:#f6f8fa;--ink:#17202b;--mute:#5a6675;--rule:#cfd6de;--focus:#2b5fb4;
--A:#1d6b57;--B:#347a4c;--C:#8a6800;--D:#b05a14;--E:#b4412f;--Q:#8e99a6}
@media(prefers-color-scheme:dark){:root{--paper:#11161c;--sheet:#171e26;--ink:#e2e8ee;--mute:#93a0ae;--rule:#2a333e;--focus:#7fa8ec;--Q:#3d4a58}}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:4.5rem}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.t,details.block>summary::before{transition:none}.t:hover{transform:none}}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 "Public Sans",system-ui,sans-serif;
display:grid;grid-template-columns:14.5rem minmax(0,1fr)}
a{color:inherit}a:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
code,.id,.ev{font-family:"Spline Sans Mono",ui-monospace,monospace}
.mute{color:var(--mute)}
.rail{position:sticky;top:0;height:100vh;overflow:auto;padding:1.5rem 1rem 2rem;border-right:1px solid var(--rule);font-size:.875rem}
.rail a{display:flex;gap:.55rem;align-items:center;padding:.28rem .5rem;border-radius:.4rem;text-decoration:none;flex:none}
.rail a:hover,.rail a.on{background:var(--sheet)}.rail a.on{font-weight:600}
.r-top{font-weight:800;font-size:1rem}.r-h{margin:1.4rem .5rem .3rem;color:var(--mute);font-size:.8rem}
main{padding:2.5rem clamp(1rem,4vw,3.5rem) 6rem;max-width:72rem;min-width:0}
.hero h1{font-size:clamp(2.6rem,7vw,4.6rem);line-height:1;letter-spacing:-.035em;font-weight:800;margin:0 0 .6rem}
.score{font-size:1.3rem;font-weight:600;margin:0}.hero .mute{margin:.2rem 0 1rem}
.bar{display:flex;height:.7rem;border-radius:.35rem;overflow:hidden;max-width:34rem;margin-bottom:.6rem}
.bar span{display:flex;align-items:center;justify-content:center;font-size:0;color:#fff}
.overview{margin:2.2rem 0 1rem}.grid{overflow-x:auto}
table{border-collapse:separate;border-spacing:3px}th{font-weight:600;font-size:.78rem;color:var(--mute);text-align:center;padding:0 .2rem}
th.an{text-align:left;font-size:.92rem;color:var(--ink);padding-right:.7rem;white-space:nowrap;position:sticky;left:0;z-index:1;background:var(--paper)}th.an a{text-decoration:none}
.t{display:flex;align-items:center;justify-content:center;width:2.6rem;height:2.3rem;border-radius:.3rem;font-weight:800;color:#fff;text-decoration:none;
transition:transform .12s}.t:hover{transform:scale(1.12)}.t.big{width:3rem;height:2.3rem;font-size:1.1rem}
td.na{text-align:center;color:var(--rule)}
.gA{background:var(--A)}.gB{background:var(--B)}.gC{background:var(--C)}.gD{background:var(--D)}.gE{background:var(--E)}
.q{background:repeating-linear-gradient(135deg,var(--Q) 0 4px,transparent 4px 8px);color:var(--ink)}
.legend{color:var(--mute);font-size:.85rem;max-width:44rem}
.tools{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:.6rem 1.2rem;align-items:center;padding:.7rem 0;
background:var(--paper);border-bottom:1px solid var(--rule);font-size:.9rem}
.tools input[type=search]{flex:1 1 16rem;font:inherit;padding:.45rem .7rem;border:1px solid var(--rule);border-radius:.4rem;background:var(--sheet);color:inherit}
section.area,section.across{padding:2.6rem 0 1rem;border-bottom:1px solid var(--rule)}
section.area>header{display:flex;gap:1rem;align-items:center;margin-bottom:1rem}
h2{font-size:1.9rem;letter-spacing:-.02em;margin:0;line-height:1.1}h3{font-size:1.05rem;margin:0}
section.area>header p{margin:.15rem 0 0;font-size:.9rem}
.angle{margin:1.3rem 0}.angle h4{display:flex;gap:.5rem;align-items:center;margin:0 0 .4rem;font-size:.95rem}
.pill{display:inline-flex;align-items:center;justify-content:center;min-width:1.7rem;height:1.7rem;border-radius:.3rem;font-weight:800;color:#fff;font-size:.9rem;flex:none}
.pill.sm{min-width:1.3rem;height:1.3rem;font-size:.72rem}.pill.lg{min-width:3.6rem;height:3.6rem;font-size:1.9rem;border-radius:.5rem}
details.crit{background:var(--sheet);border-radius:.45rem;margin:.35rem 0}
details.crit>summary{display:flex;gap:.7rem;align-items:flex-start;padding:.6rem .8rem;cursor:pointer;list-style:none}
details.crit>summary::-webkit-details-marker{display:none}
.q-t{display:flex;flex-wrap:wrap;gap:.2rem .6rem;align-items:baseline}
.id{font-size:.76rem;color:var(--mute)}.flag{font-size:.76rem;border:1px solid var(--rule);border-radius:1rem;padding:0 .5rem;color:var(--mute)}
.sc{padding:.1rem .9rem .5rem 3.2rem}.sc p{margin:.35rem 0;max-width:68ch}
.ev{font-size:.8rem;color:var(--mute);white-space:pre-wrap;word-break:break-word}.fix{font-size:.92rem}
details.block{margin:1.6rem 0 .4rem}details.block>summary{display:flex;gap:.5rem;align-items:center;cursor:pointer;list-style:none}
details.block>summary::-webkit-details-marker{display:none}
details.block>summary::before{content:"▸";color:var(--mute);transition:transform .12s}
details.block[open]>summary::before{transform:rotate(90deg)}
.block{margin-top:1.6rem}dl{margin:.6rem 0 0}dt{font-weight:600;margin-top:.8rem}dd{margin:.2rem 0 0;max-width:72ch}
ul.swaps{list-style:none;padding:0}.swap{background:var(--sheet);border-radius:.45rem;padding:.6rem .9rem;margin:.5rem 0}.swap p{margin:.25rem 0;max-width:72ch}
.across p,.across li{max-width:72ch}.across h4{margin:1.2rem 0 .3rem}ol.batches li{margin:.4rem 0}ol.batches a{text-decoration:none}
@media(max-width:60rem){body{display:block}.rail{position:sticky;top:0;z-index:3;height:auto;display:flex;gap:.2rem;overflow-x:auto;
white-space:nowrap;padding:.5rem .7rem;border-right:0;border-bottom:1px solid var(--rule);background:var(--paper)}
.r-h{display:none}.t{width:2.2rem;height:2rem}.t.big{width:2.5rem;height:2rem}.tools{top:3.2rem}html{scroll-padding-top:9rem}.sc{padding-left:.9rem}}
"""

JS = """
const q=document.getElementById('q'),disp=document.getElementById('disp'),pass=document.getElementById('pass'),none=document.getElementById('none');
function apply(){const t=q.value.trim().toLowerCase();let shown=0;
document.querySelectorAll('details.crit').forEach(d=>{const ok=(!t||d.dataset.text.includes(t))&&(!disp.checked||d.dataset.disputed==='1')&&(pass.checked||d.dataset.pass==='0');
d.hidden=!ok;if(ok)shown++;});
document.querySelectorAll('.angle').forEach(a=>a.hidden=!a.querySelector('details.crit:not([hidden])'));
none.hidden=shown>0;}
function reveal(id){if(!id||!id.startsWith('cell-'))return;const el=document.getElementById(id);if(!el||!el.hidden)return;
pass.checked=true;apply();if(el.hidden){q.value='';disp.checked=false;apply();}el.scrollIntoView();}
[q,disp,pass].forEach(e=>e.addEventListener('input',apply));apply();reveal(location.hash.slice(1));
addEventListener('hashchange',()=>reveal(location.hash.slice(1)));
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#cell-"]');if(a)reveal(a.getAttribute('href').slice(1));});
const links=[...document.querySelectorAll('.rail a')],byId=new Map(links.map(a=>[a.getAttribute('href').slice(1),a]));
function mark(l){links.forEach(x=>x.classList.remove('on'));l.classList.add('on');l.scrollIntoView({block:'nearest',inline:'nearest'});}
links.forEach(l=>l.addEventListener('click',()=>mark(l)));
const io=new IntersectionObserver(es=>es.forEach(e=>{if(!e.isIntersecting)return;const l=byId.get(e.target.id);if(l)mark(l);}),{rootMargin:'-15% 0px -75% 0px'});
document.querySelectorAll('header[id],section[id]').forEach(s=>io.observe(s));
"""
