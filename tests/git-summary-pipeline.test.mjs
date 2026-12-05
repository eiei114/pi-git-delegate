import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { textResult } = await import("../lib/tool-result.ts");
const {
  createGitSummaryPipelineOptions,
  executeGitSummaryPipeline,
} = await import("../lib/git-summary-pipeline.ts");
const { createEchoSubagentRunner, setSubagentRunnerForTests } = await import("../lib/subagent-runner.ts");
const { DIFF_SUMMARY_PROMPT } = await import("../lib/prompts.ts");

const tempRepos = [];

function createTempGitRepo() {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-pipeline-"));
  execSync("git init", { cwd, stdio: "ignore" });
  execSync('git config user.email "test@example.com"', { cwd, stdio: "ignore" });
  execSync('git config user.name "Test User"', { cwd, stdio: "ignore" });
  tempRepos.push(cwd);
  return cwd;
}

function commitAll(cwd, message) {
  execSync("git add -A", { cwd, stdio: "ignore" });
  execSync(`git commit -m "${message}"`, { cwd, stdio: "ignore" });
}

test.beforeEach(() => {
  setSubagentRunnerForTests(createEchoSubagentRunner("Pipeline summary."));
});

test.after(() => {
  setSubagentRunnerForTests(undefined);
  for (const cwd of tempRepos.splice(0)) {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("textResult returns typed text content and details", () => {
  const result = textResult("hello", { ref: "HEAD", empty: true });
  assert.deepEqual(result.content, [{ type: "text", text: "hello" }]);
  assert.deepEqual(result.details, { ref: "HEAD", empty: true });
});

test("createGitSummaryPipelineOptions preserves tool settings and applies context routing", () => {
  const signal = new AbortController().signal;
  const options = createGitSummaryPipelineOptions(
    { cwd: "/workspace" },
    { provider: "anthropic", model: "haiku" },
    signal,
    {
      toolName: "git_diff_summary",
      gitArgs: ["diff", "HEAD"],
      summaryPrompt: DIFF_SUMMARY_PROMPT,
      details: { ref: "HEAD" },
      gitFailureLabel: "git diff",
      emptyMessage: "No changes found.",
    },
  );

  assert.equal(options.cwd, "/workspace");
  assert.deepEqual(options.override, { provider: "anthropic", model: "haiku" });
  assert.equal(options.signal, signal);
  assert.deepEqual(options.gitArgs, ["diff", "HEAD"]);
});

test("executeGitSummaryPipeline delegates to subagent on non-empty git output", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");

  const result = await executeGitSummaryPipeline({
    toolName: "git_diff_summary",
    gitArgs: ["diff", "HEAD"],
    summaryPrompt: DIFF_SUMMARY_PROMPT,
    cwd,
    details: { ref: "HEAD" },
    override: { provider: "anthropic", model: "claude-haiku-4-5" },
    gitFailureLabel: "git diff",
    emptyMessage: "No changes found.",
  });

  assert.equal(result.content[0].text, "Pipeline summary.");
  assert.deepEqual(result.details, {
    ref: "HEAD",
    provider: "anthropic",
    model: "claude-haiku-4-5",
  });
});

for (const { stderr, diagnostic, description } of [
  {
    stderr: "  Model not found; check the configured model ID.\n",
    diagnostic: "Subagent failed with exit code 1: Model not found; check the configured model ID.",
    description: "reports stderr instead of partial output",
  },
  {
    stderr: "   \n",
    diagnostic: "Subagent failed with exit code 1.",
    description: "reports the exit code when stderr is blank",
  },
]) {
  test(`executeGitSummaryPipeline ${description} on subagent failure`, async () => {
    const cwd = createTempGitRepo();
    writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
    commitAll(cwd, "initial");
    writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
    setSubagentRunnerForTests(async () => ({
      exitCode: 1,
      outputText: "Partial summary.",
      stderr,
    }));

    const result = await executeGitSummaryPipeline({
      toolName: "git_diff_summary",
      gitArgs: ["diff", "HEAD"],
      summaryPrompt: DIFF_SUMMARY_PROMPT,
      cwd,
      details: { ref: "HEAD" },
      gitFailureLabel: "git diff",
      emptyMessage: "No changes found.",
    });

    assert.deepEqual(result.details, { ref: "HEAD", error: true });
    assert.deepEqual(result.content, [{ type: "text", text: diagnostic }]);
  });
}

for (const { exitCode, stderr, description } of [
  { exitCode: 0, stderr: "", description: "reports a cancelled run as cancelled" },
  { exitCode: 1, stderr: "killed", description: "reports cancellation even on a non-zero exit" },
]) {
  test(`executeGitSummaryPipeline ${description}`, async () => {
    const cwd = createTempGitRepo();
    writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
    commitAll(cwd, "initial");
    writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
    setSubagentRunnerForTests(async () => ({
      exitCode,
      outputText: "",
      stderr,
      aborted: true,
    }));

    const result = await executeGitSummaryPipeline({
      toolName: "git_diff_summary",
      gitArgs: ["diff", "HEAD"],
      summaryPrompt: DIFF_SUMMARY_PROMPT,
      cwd,
      details: { ref: "HEAD" },
      gitFailureLabel: "git diff",
      emptyMessage: "No changes found.",
    });

    assert.deepEqual(result.details, { ref: "HEAD", cancelled: true });
    assert.deepEqual(result.content, [{ type: "text", text: "Subagent run was cancelled." }]);
  });
}

test("executeGitSummaryPipeline keeps the no-summary error for a non-cancelled text-less exit", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
  setSubagentRunnerForTests(async () => ({ exitCode: 0, outputText: "", stderr: "" }));

  const result = await executeGitSummaryPipeline({
    toolName: "git_diff_summary",
    gitArgs: ["diff", "HEAD"],
    summaryPrompt: DIFF_SUMMARY_PROMPT,
    cwd,
    details: { ref: "HEAD" },
    gitFailureLabel: "git diff",
    emptyMessage: "No changes found.",
  });

  assert.deepEqual(result.details, { ref: "HEAD", error: true });
  assert.deepEqual(result.content, [{ type: "text", text: "Subagent returned no summary." }]);
});

test("executeGitSummaryPipeline surfaces the non-JSON stream diagnostic instead of the blank summary error", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
  const diagnostic =
    'Subagent stream was not JSON: dropped 1 unparseable stdout line(s) and saw no message_end event. First unparseable line: "Warning: provider banner"';
  setSubagentRunnerForTests(async () => ({ exitCode: 0, outputText: "", stderr: diagnostic }));

  const result = await executeGitSummaryPipeline({
    toolName: "git_diff_summary",
    gitArgs: ["diff", "HEAD"],
    summaryPrompt: DIFF_SUMMARY_PROMPT,
    cwd,
    details: { ref: "HEAD" },
    gitFailureLabel: "git diff",
    emptyMessage: "No changes found.",
  });

  assert.deepEqual(result.details, { ref: "HEAD", error: true });
  assert.deepEqual(result.content, [{ type: "text", text: diagnostic }]);
});

test("executeGitSummaryPipeline explains output overflow without invoking the subagent", async () => {
  const cwd = createTempGitRepo();
  const largeFile = join(cwd, "large.txt");
  writeFileSync(largeFile, "x".repeat(11 * 1024 * 1024), "utf8");
  execSync("git add --intent-to-add large.txt", { cwd, stdio: "ignore" });
  let subagentCalls = 0;
  setSubagentRunnerForTests(async () => {
    subagentCalls += 1;
    return { exitCode: 0, outputText: "unexpected", stderr: "" };
  });

  const result = await executeGitSummaryPipeline({
    toolName: "git_diff_summary",
    gitArgs: ["diff", "--", "large.txt"],
    summaryPrompt: DIFF_SUMMARY_PROMPT,
    cwd,
    details: { ref: "HEAD" },
    gitFailureLabel: "git diff",
    emptyMessage: "No changes found.",
  });

  assert.equal(
    result.content[0].text,
    "git diff output exceeded the 10 MiB limit; narrow the ref or path.",
  );
  assert.equal(result.details.error, true);
  assert.equal(subagentCalls, 0);
});

test("executeGitSummaryPipeline explains a missing git executable without invoking the subagent", async () => {
  const cwd = createTempGitRepo();
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const originalPath = process.env[pathKey];
  let subagentCalls = 0;
  setSubagentRunnerForTests(async () => {
    subagentCalls += 1;
    return { exitCode: 0, outputText: "unexpected", stderr: "" };
  });
  process.env[pathKey] = "";

  try {
    const result = await executeGitSummaryPipeline({
      toolName: "git_diff_summary",
      gitArgs: ["diff", "HEAD"],
      summaryPrompt: DIFF_SUMMARY_PROMPT,
      cwd,
      details: { ref: "HEAD" },
      gitFailureLabel: "git diff",
      emptyMessage: "No changes found.",
    });

    assert.equal(result.content[0].text, "git executable not found.");
    assert.equal(result.details.error, true);
    assert.equal(subagentCalls, 0);
  } finally {
    if (originalPath === undefined) delete process.env[pathKey];
    else process.env[pathKey] = originalPath;
  }
});

test("executeGitSummaryPipeline uses onGitFailure before default git error", async () => {
  const cwd = createTempGitRepo();

  const result = await executeGitSummaryPipeline({
    toolName: "git_log_summary",
    gitArgs: ["log", "--oneline", "HEAD~1..HEAD"],
    summaryPrompt: DIFF_SUMMARY_PROMPT,
    cwd,
    details: { range: "HEAD~1..HEAD" },
    gitFailureLabel: "git log",
    emptyMessage: "No commits in range.",
    onGitFailure: (gitResult) => {
      if (/does not have any commits|unknown revision/i.test(gitResult.stderr)) {
        return textResult("Custom empty range.", { range: "HEAD~1..HEAD", empty: true });
      }
      return undefined;
    },
  });

  assert.equal(result.content[0].text, "Custom empty range.");
  assert.equal(result.details.empty, true);
});
