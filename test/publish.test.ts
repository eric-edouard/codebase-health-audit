import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublishConfigSchema } from "../src/core/publish-schema";
import { publishFilesToBranch } from "../src/git/publish";
import { runGit } from "../src/git/snapshot";

describe("Git branch publisher", () => {
  test("creates an orphan health-reports branch and updates it without dirtying the working tree", async () => {
    const repo = await mkdtemp(join(tmpdir(), "health-publish-repo-"));
    try {
      await runGit(repo, ["init", "-b", "main"]);
      await runGit(repo, ["config", "user.name", "Test"]);
      await runGit(repo, ["config", "user.email", "test@example.com"]);
      await writeFile(join(repo, "README.md"), "# Demo\n");
      await runGit(repo, ["add", "README.md"]);
      await runGit(repo, ["commit", "-m", "init"]);

      // Leave an uncommitted dirty file in the user's working tree
      await writeFile(join(repo, "dirty.txt"), "do not touch\n");

      const config = PublishConfigSchema.parse({ mode: "branch", branch: "health-reports", push: false });
      const first = await publishFilesToBranch({
        repo,
        config,
        files: {
          "docs/health/README.md": "# Health v1\n",
          "docs/health/badges/health.svg": "<svg></svg>",
        },
        commitMessage: "chore(health): first",
      });
      expect(first.committed).toBe(true);
      expect(first.pushed).toBe(false);
      expect(first.commitSha).toBeTruthy();

      // Re-publishing identical files should be a clean no-op
      const noop = await publishFilesToBranch({
        repo,
        config,
        files: {
          "docs/health/README.md": "# Health v1\n",
          "docs/health/badges/health.svg": "<svg></svg>",
        },
        commitMessage: "chore(health): noop",
      });
      expect(noop.committed).toBe(false);

      // Verify working tree and active branch were untouched
      expect(await runGit(repo, ["branch", "--show-current"])).toBe("main");
      expect(await runGit(repo, ["status", "--porcelain"])).toBe("?? dirty.txt");
      const published = await runGit(repo, ["show", "health-reports:docs/health/README.md"]);
      expect(published).toBe("# Health v1");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
