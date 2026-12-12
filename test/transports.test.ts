import { expect, test } from "bun:test";
import { estimateCostUsd } from "../src/core/usage";
import { agyInput } from "../src/llm/agy";
import { parseCliEnvelope } from "../src/llm/envelope";

const prompt = `${"a".repeat(154999)}🍎${"b".repeat(200000)}`;
const messages = agyInput(prompt)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line).message.content as string);
const receipts = messages.map((m) => m.split("Receipt: ").at(-1));
const init = { event: "init", init: { model: "gemini-4-neon-medium" } };
const results = receipts.map((receipt, i) => ({
  event: "result",
  result: {
    status: "SUCCESS",
    num_turns: i + 1,
    response: i === receipts.length - 1 ? JSON.stringify({ receipt, grades: [] }) : receipt,
    usage: { input_tokens: (i + 1) * 100, output_tokens: i + 1, cache_read_tokens: 5 },
  },
}));
function parse(events: unknown[]) {
  return parseCliEnvelope("agy", events.map((x) => JSON.stringify(x)).join("\n"), prompt, init.init.model);
}
test("Antigravity requires the complete sequence, correct model and receipts, counts cumulative usage once", () => {
  expect(messages).toHaveLength(3);
  expect(messages.join("")).toContain("🍎");
  const ok = parse([init, ...results]);
  expect(ok.text).toContain("grades");
  expect(ok.usage).toMatchObject({ inputTokens: 300, outputTokens: 3, cachedInputTokens: 5 });
  for (const events of [
    [init, ...results.slice(0, -1)],
    [init, ...results.slice(1)],
    [init, { event: "step_update", step_update: { step_type: "command" } }, ...results],
    [{ event: "init", init: { model: "other" } }, ...results],
    [init, ...results.map((r) => ({ ...r, result: { ...r.result, finished_reason: "print_timeout" } }))],
    [init, ...results.map((r) => ({ ...r, result: { ...r.result, response: "wrong" } }))],
  ]) {
    expect(parse(events).text).toBe("");
    expect(parse(events).usage.incomplete).toBe(true);
  }
});
test("Gemini does not match the mini pricing rule", () => {
  const counts = { inputTokens: 1000000, cachedInputTokens: 0, outputTokens: 0, cacheWriteTokens: 0 };
  expect(estimateCostUsd("gemini-4-neon-medium", counts)).toBe(3);
  expect(estimateCostUsd("gpt-mini", counts)).toBe(0.25);
});
test("Codex tolerates its disabled host notice but rejects tool or failed turns", () => {
  const message = { type: "item.completed", item: { type: "agent_message", text: "yes" } };
  const done = { type: "turn.completed", usage: { input_tokens: 1 } };
  const notice = {
    type: "item.completed",
    item: { type: "error", message: "Code Mode is unavailable because code-mode host is disabled." },
  };
  const read = (...events: unknown[]) =>
    parseCliEnvelope("codex", events.map((x) => JSON.stringify(x)).join("\n"), "query", "gpt-6.3-astra").text;
  expect(read(notice, message, done)).toBe("yes");
  expect(read(message)).toBe("");
  expect(
    read({ type: "item.started", item: { type: "command_execution", message: null } }, message, done),
  ).toBe("");
  for (const line of ["{broken", "[redacted]", '{"type":"item.completed"}']) {
    const result = parseCliEnvelope(
      "codex",
      [line, JSON.stringify(message), JSON.stringify(done)].join("\n"),
      "query",
      "gpt-6.3-astra",
    );
    expect(result.text).toBe("");
    expect(result.usage.incomplete).toBe(true);
  }
  expect(read({ type: "item.started", item: { type: "command_execution" } }, message, done)).toBe("");
  expect(read(message, done, { type: "turn.failed" })).toBe("");
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { invokeLlmJson, requireIsolatedLogin } from "../src/llm/adapters";

test("isolated print sessions force file login without accessing the desktop keychain", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fake-agy-"));
  const previous = process.env.HEALTH_AGY_AUTH_FILE;
  try {
    const login = join(dir, "fixture");
    process.env.HEALTH_AGY_AUTH_FILE = login;
    await expect(requireIsolatedLogin()).rejects.toThrow("nonempty");
    for (const empty of ["", "  \n"]) {
      await writeFile(login, empty);
      await expect(requireIsolatedLogin()).rejects.toThrow("nonempty");
    }
    await writeFile(login, "fixture");
    const q = "one";
    const receipt = JSON.parse(agyInput(q)).message.content.split("Receipt: ").at(-1);
    const reply = {
      event: "result",
      result: {
        status: "SUCCESS",
        response: JSON.stringify({ receipt, ok: true }),
        num_turns: 1,
        usage: { input_tokens: 4, output_tokens: 3 },
      },
    };
    await writeFile(
      join(dir, "agy"),
      `#!/bin/sh
set -eu
test "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = "1"
test -L "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"
test ! -e "$HOME/.gemini/config/mcp_config.json"
cat >/dev/null
echo '${JSON.stringify(init)}'
printf '%s\\n' '${JSON.stringify(reply)}'
`,
      { mode: 0o755 },
    );
    const call = await invokeLlmJson({
      selected: {
        model: {
          id: init.init.model,
          source: "config",
          provider: "antigravity",
          cli: "agy",
          tier: "middle",
          defaultEffort: "medium",
          contextWindow: 200000,
          env: { PATH: `${dir}:/bin:/usr/bin` },
        },
        effort: "medium",
      },
      prompt: q,
      schema: z.object({ ok: z.literal(true) }),
      singleAttempt: true,
    });
    expect(call.ok).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.HEALTH_AGY_AUTH_FILE;
    else process.env.HEALTH_AGY_AUTH_FILE = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
