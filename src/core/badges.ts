import type { BroadRead } from "./broad-schema";
import { GRADES, type Grade } from "./grades";
import { gradeIndex, passSummary } from "./ladder";
import type { StoredScoreboard } from "./scoreboard-schema";

type BadgeName = "health" | "grades" | "risks" | "cuts" | "audited";

const COLORS = {
  label: "#1f2328",
  good: "#059669",
  warn: "#d97706",
  bad: "#e11d48",
  neutral: "#59636e",
} as const;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function estimateTextWidth(text: string): number {
  let px = 0;
  for (const ch of text) {
    if ("il1.,:;!|'· ".includes(ch)) px += 4.2;
    else if ("mwMW%".includes(ch)) px += 9.2;
    else if (/[A-Z]/.test(ch)) px += 7.4;
    else px += 6.4;
  }
  return Math.ceil(px) + 14;
}

/** Flat-square SVG badge matching GitHub's flat-square style (zero network, works on private repos). */
function renderFlatSquareSvg(label: string, value: string, valueColor: string): string {
  const lw = estimateTextWidth(label);
  const vw = estimateTextWidth(value);
  const total = lw + vw;
  const lx = Math.round((lw / 2) * 10);
  const vx = Math.round((lw + vw / 2) * 10);
  const safeLabel = escapeXml(label);
  const safeValue = escapeXml(value);
  const aria = escapeXml(`${label}: ${value}`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${aria}">`,
    `<title>${aria}</title>`,
    `<g shape-rendering="crispEdges">`,
    `<rect width="${lw}" height="20" fill="${COLORS.label}"/>`,
    `<rect x="${lw}" width="${vw}" height="20" fill="${valueColor}"/>`,
    `</g>`,
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">`,
    `<text x="${lx}" y="140" transform="scale(.1)" fill="#fff">${safeLabel}</text>`,
    `<text x="${vx}" y="140" transform="scale(.1)" fill="#fff" font-weight="bold">${safeValue}</text>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

function ratioColor(passing: number, counted: number): string {
  if (counted === 0) return COLORS.neutral;
  const pct = passing / counted;
  if (pct >= 0.9) return COLORS.good;
  if (pct >= 0.7) return COLORS.warn;
  return COLORS.bad;
}

function gradeDistSummary(board: StoredScoreboard): { text: string; color: string } {
  const counts = new Map<Grade, number>();
  let ungraded = 0;
  let worstIdx = -1;
  for (const c of board.criteria) {
    if (!c.counted) continue;
    if (!c.grade) {
      ungraded++;
      continue;
    }
    counts.set(c.grade, (counts.get(c.grade) ?? 0) + 1);
    worstIdx = Math.max(worstIdx, gradeIndex(c.grade));
  }
  const parts: string[] = [];
  for (const g of GRADES) {
    const n = counts.get(g) ?? 0;
    if (n > 0) parts.push(`${n}${g}`);
  }
  if (ungraded > 0) parts.push(`${ungraded}?`);
  const color =
    worstIdx < 0 ? COLORS.neutral : worstIdx <= 1 ? COLORS.good : worstIdx === 2 ? COLORS.warn : COLORS.bad;
  return { text: parts.join(" · ") || "none", color };
}

function risksBadge(broad: BroadRead | null): { value: string; color: string } {
  if (!broad) return { value: "n/a", color: COLORS.neutral };
  const high = broad.systemicRisks.filter((r) => r.severity === "high").length;
  const med = broad.systemicRisks.filter((r) => r.severity === "medium").length;
  const low = broad.systemicRisks.filter((r) => r.severity === "low").length;
  const parts = [
    high > 0 ? `${high} high` : null,
    med > 0 ? `${med} med` : null,
    low > 0 ? `${low} low` : null,
  ].filter(Boolean);
  const color = high >= 2 ? COLORS.bad : high === 1 || med > 0 ? COLORS.warn : COLORS.good;
  return { value: parts.join(" · ") || "0 risks", color };
}

export function renderHealthBadges(input: {
  runId: string;
  scoreboard: StoredScoreboard;
  broadRead: BroadRead | null;
}): Record<BadgeName, string> {
  const { scoreboard, broadRead } = input;
  const { passing, counted, pct, freshCount } = passSummary(scoreboard.criteria);

  const dist = gradeDistSummary(scoreboard);
  const risks = risksBadge(broadRead);
  const cleanLines = broadRead?.netSavings.cleanLines ?? 0;
  const cutsValue = broadRead
    ? cleanLines > 0
      ? `-${cleanLines.toLocaleString("en-US")} lines`
      : "0 lines"
    : "n/a";
  const cutsColor = !broadRead ? COLORS.neutral : cleanLines === 0 ? COLORS.good : COLORS.neutral;
  const dateLabel = (scoreboard.at ?? input.runId).slice(0, 10);
  const partialTag = freshCount > 0 && freshCount < scoreboard.criteria.length ? " · partial" : "";

  return {
    health: renderFlatSquareSvg(
      "health",
      `${passing}/${counted} passing · ${pct}%`,
      ratioColor(passing, counted),
    ),
    grades: renderFlatSquareSvg("grades", dist.text, dist.color),
    risks: renderFlatSquareSvg("systemic risks", risks.value, risks.color),
    cuts: renderFlatSquareSvg("clean cuts", cutsValue, cutsColor),
    audited: renderFlatSquareSvg(
      "audited",
      `${dateLabel} · ${scoreboard.sha.slice(0, 7)}${partialTag}`,
      COLORS.neutral,
    ),
  };
}

/** Generate the copy-pasteable (or marker-managed) README badge block for a repo. */
export function renderReadmeBadgesBlock(opts: {
  dir: string;
  repoWebUrl?: string | null;
  branch?: string | null;
}): string {
  const dir = opts.dir.replace(/^\/+|\/+$/g, "");
  const imgBase =
    opts.repoWebUrl && opts.branch ? `${opts.repoWebUrl}/raw/${opts.branch}/${dir}/badges` : `${dir}/badges`;
  const docUrl =
    opts.repoWebUrl && opts.branch
      ? `${opts.repoWebUrl}/blob/${opts.branch}/${dir}/README.md`
      : `${dir}/README.md`;
  const pills: Array<[string, BadgeName, string]> = [
    ["Health", "health", ""],
    ["Grades", "grades", "#latest-matrix"],
    ["Systemic Risks", "risks", "#systemic-risks"],
    ["Clean Cuts", "cuts", "#cut-ledger"],
    ["Audited", "audited", ""],
  ];
  const links = pills.map(
    ([alt, name, hash]) => `  <a href="${docUrl}${hash}"><img src="${imgBase}/${name}.svg" alt="${alt}"></a>`,
  );
  return [
    "<!-- codebase-health:start -->",
    '<p align="center">',
    ...links,
    "</p>",
    "<!-- codebase-health:end -->",
  ].join("\n");
}
