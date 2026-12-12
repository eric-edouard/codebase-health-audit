import type { StaticFinding } from "./schemas";

const globCache = new Map<string, Bun.Glob>();

export function matchesAnyGlob(file: string, patterns: readonly string[]): boolean {
  for (const pat of patterns) {
    let glob = globCache.get(pat);
    if (!glob) {
      glob = new Bun.Glob(pat);
      globCache.set(pat, glob);
    }
    if (glob.match(file)) return true;
  }
  return false;
}

export function scopeFindings(raw: StaticFinding[], repoDir: string, exclude: readonly string[]) {
  return raw
    .filter((f) => !matchesAnyGlob(f.file.replace(`${repoDir}/`, ""), exclude))
    .map((f) => ({ ...f, file: f.file.replace(`${repoDir}/`, "") }));
}
