/** Build a compact directory tree summary for the workspace area prompt. */
export function buildWorkspaceSummary(trackedFiles: readonly string[]): string {
  const byDir = new Map<string, number>();
  for (const f of trackedFiles) {
    const parts = f.split("/");
    const dir = parts.length <= 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const treeLines = [...byDir.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, count]) => `- ${dir}/ (${count} file${count === 1 ? "" : "s"})`);
  return ["## Repository Folder Structure (compact tree)", ...treeLines].join("\n");
}
