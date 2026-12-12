import type { BroadRead } from "./broad-schema";
import { GRADES, type Grade } from "./grades";
import { gradeIndex, passSummary } from "./ladder";
import type { StoredScoreboard } from "./scoreboard-schema";

type BadgeName = "health" | "grade" | "risks" | "audited";

const COLORS = {
  label: "#1f2328",
  good: "#059669",
  warn: "#d97706",
  bad: "#e11d48",
  neutral: "#59636e",
} as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function estimateTextWidth(text: string, bold = false): number {
  let px = 0;
  for (const ch of text) {
    if ("il1.,:;!|'· ".includes(ch)) px += 4.6;
    else if ("mwMW%".includes(ch)) px += 9.8;
    else if (/[A-Z]/.test(ch)) px += 7.8;
    else px += 6.8;
  }
  const scaled = bold ? px * 1.12 : px;
  return Math.ceil(scaled) + (bold ? 20 : 16);
}

/** Flat-square SVG badge matching GitHub's flat-square style (zero network, works on private repos). */
function renderFlatSquareSvg(label: string, value: string, valueColor: string): string {
  const lw = estimateTextWidth(label, false);
  const vw = estimateTextWidth(value, true);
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

function gradeSummary(board: StoredScoreboard): { text: string; color: string } {
  let sumIdx = 0;
  let graded = 0;
  let worstIdx = -1;
  for (const c of board.criteria) {
    if (!c.counted || !c.grade || c.single || c.stale) continue;
    const idx = gradeIndex(c.grade);
    sumIdx += idx;
    graded++;
    if (idx > worstIdx) worstIdx = idx;
  }
  if (graded === 0 || worstIdx < 0) return { text: "ungraded", color: COLORS.neutral };
  const avgIdx = Math.round(sumIdx / graded);
  const avgGrade: Grade = GRADES[avgIdx] ?? "C";
  const worstGrade: Grade = GRADES[worstIdx] ?? "E";
  const color = avgIdx <= 1 ? COLORS.good : avgIdx === 2 ? COLORS.warn : COLORS.bad;
  return { text: `avg ${avgGrade} · worst ${worstGrade}`, color };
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

function formatCompactDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m?.[2] || !m[3]) return iso.slice(0, 10);
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month}` : iso.slice(0, 10);
}

export function renderHealthBadges(input: {
  runId: string;
  scoreboard: StoredScoreboard;
  broadRead: BroadRead | null;
}): Record<BadgeName, string> {
  const { scoreboard, broadRead } = input;
  const { passing, counted, pct } = passSummary(scoreboard.criteria);
  const grade = gradeSummary(scoreboard);
  const risks = risksBadge(broadRead);
  const dateLabel = formatCompactDate(scoreboard.at ?? input.runId);

  return {
    health: renderFlatSquareSvg("health", `${passing}/${counted} · ${pct}%`, ratioColor(passing, counted)),
    grade: renderFlatSquareSvg("grade", grade.text, grade.color),
    risks: renderFlatSquareSvg("risks", risks.value, risks.color),
    audited: renderFlatSquareSvg("audited", `${dateLabel} · ${scoreboard.sha.slice(0, 7)}`, COLORS.neutral),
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
    ["Grade", "grade", "#latest-matrix"],
    ["Risks", "risks", "#systemic-risks"],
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
