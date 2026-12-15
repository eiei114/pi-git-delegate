import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

const { executeGitDiffSummary } = await import("../lib/tools/git-diff-summary.ts");
const { executeGitLogSummary } = await import("../lib/tools/git-log-summary.ts");
const { executeGitBlameSummary } = await import("../lib/tools/git-blame-summary.ts");
const { createEchoSubagentRunner, setSubagentRunnerForTests } = await import("../lib/subagent-runner.ts");

const tempRepos = [];

function createTempGitRepo() {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-git-"));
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

test.before(() => {
  setSubagentRunnerForTests(createEchoSubagentRunner("Delegated git summary."));
});

test.after(() => {
  setSubagentRunnerForTests(undefined);
  for (const cwd of tempRepos.splice(0)) {
    rmSync(cwd, { recursive: true, force: true });
  }
});

/**
 * Captures every prompt handed to the subagent so a diff test can prove that an
 * empty result stayed local: no prompt means no model call and no extra cost.
 */
function captureSubagentPrompts(t) {
  const prompts = [];
  const echoRunner = createEchoSubagentRunner("Delegated git summary.");
  setSubagentRunnerForTests(async (request) => {
    prompts.push(request.prompt);
    return echoRunner(request);
  });
  t.after(() => setSubagentRunnerForTests(createEchoSubagentRunner("Delegated git summary.")));
  return prompts;
}

test("git_diff_summary returns empty message without subagent when diff is empty", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  const prompts = captureSubagentPrompts(t);

  const result = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });

  assert.equal(result.content[0].text, "No changes found.");
  assert.deepEqual(result.details, { ref: "HEAD", empty: true });
  assert.deepEqual(prompts, []);
});

/**
 * A default `git_diff_summary` call is the one every clean repository hits, so a
 * regression that dropped the clean-tree short circuit would spend a model call
 * per invocation. Assert the exact answer, the exact details and the empty
 * prompt list: the echo runner answers "Delegated git summary.", which both the
 * text and the details compare against, so removing the early return fails here.
 */
test("git_diff_summary answers the default ref on a clean tree without a subagent", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  const prompts = captureSubagentPrompts(t);
  // The test's premise: no tracked diff and no untracked file, which is the
  // only state that reaches the early return.
  assert.equal(
    execSync("git status --porcelain --untracked-files=all", { cwd, encoding: "utf8" }).trim(),
    "",
  );

  for (const params of [{}, { ref: " " }]) {
    const result = await executeGitDiffSummary(params, { cwd });

    assert.equal(result.content[0].text, "No changes found.");
    assert.deepEqual(result.details, { ref: "HEAD", empty: true });
    assert.deepEqual(prompts, [], "a clean tree must never reach the subagent runner");
  }
});

test("git_diff_summary names untracked files instead of claiming nothing changed", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  const untracked = ["a.verse", "b.verse", "c.verse"];
  for (const name of untracked) {
    writeFileSync(join(cwd, name), "not in a diff\n", "utf8");
  }
  const prompts = captureSubagentPrompts(t);

  const result = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });

  assert.equal(
    result.content[0].text,
    "No tracked changes against HEAD. 3 untracked file(s) are not part of a diff summary: a.verse, b.verse, c.verse.",
  );
  assert.deepEqual(result.details, {
    ref: "HEAD",
    empty: true,
    untracked: { count: 3, paths: untracked },
  });
  assert.deepEqual(prompts, []);
});

test("git_diff_summary caps the untracked path list and says how many it hid", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  const untracked = Array.from(
    { length: 12 },
    (_, index) => `note-${String(index + 1).padStart(2, "0")}.txt`,
  );
  for (const name of untracked) {
    writeFileSync(join(cwd, name), "not in a diff\n", "utf8");
  }
  const prompts = captureSubagentPrompts(t);

  const result = await executeGitDiffSummary({}, { cwd });

  assert.equal(
    result.content[0].text,
    "No tracked changes against HEAD. 12 untracked file(s) are not part of a diff summary: " +
      `${untracked.slice(0, 10).join(", ")} (and 2 more).`,
  );
  assert.deepEqual(result.details, {
    ref: "HEAD",
    empty: true,
    untracked: { count: 12, paths: untracked.slice(0, 10) },
  });
  assert.deepEqual(prompts, []);
});

test("git_diff_summary keeps the clean-tree answer when listing untracked files fails", {
  // The wrapper is a POSIX shell script: Windows resolves `git` to an
  // executable, so the failure cannot be injected through PATH there.
  skip: process.platform === "win32" && "needs a POSIX git wrapper",
}, async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  const prompts = captureSubagentPrompts(t);
  const realGit = execSync("command -v git", { encoding: "utf8" }).trim();
  const wrapperDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-git-wrapper-"));
  tempRepos.push(wrapperDir);
  const wrapper = join(wrapperDir, "git");
  writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      'if [ "$1" = "ls-files" ]; then',
      '  echo "fatal: simulated ls-files failure" >&2',
      "  exit 128",
      "fi",
      `exec "${realGit}" "$@"`,
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(wrapper, 0o755);
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const originalPath = process.env[pathKey];
  process.env[pathKey] = `${wrapperDir}${delimiter}${originalPath}`;

  try {
    const result = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });

    assert.equal(result.content[0].text, "No changes found.");
    assert.equal(result.details.empty, true);
    assert.equal(result.details.error, undefined);
    assert.equal(result.details.untracked, undefined);
    assert.equal(result.details.untrackedError, "fatal: simulated ls-files failure");
    assert.deepEqual(prompts, []);
  } finally {
    if (originalPath === undefined) delete process.env[pathKey];
    else process.env[pathKey] = originalPath;
  }
});

test("git_diff_summary returns summary without raw diff in response", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
  writeFileSync(join(cwd, "untracked.txt"), "never delegated\n", "utf8");
  const prompts = captureSubagentPrompts(t);

  const result = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });

  assert.equal(result.content[0].text, "Delegated git summary.");
  assert.doesNotMatch(result.content[0].text, /diff --git/);
  assert.deepEqual(result.details, { ref: "HEAD", provider: null, model: null });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /diff --git/);
  assert.doesNotMatch(prompts[0], /untracked\.txt|never delegated/);
});

test("git_diff_summary rejects option-like refs before git or the subagent can run", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "committed\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "working tree change\n", "utf8");
  const outputPath = join(cwd, "diff-output.patch");
  let runnerCalls = 0;
  const echoRunner = createEchoSubagentRunner();
  setSubagentRunnerForTests(async (request) => {
    runnerCalls += 1;
    return echoRunner(request);
  });

  try {
    const result = await executeGitDiffSummary({ ref: ` --output=${outputPath} ` }, { cwd });

    assert.equal(result.content[0].text, "ref must not start with '-'.");
    assert.equal(result.details.error, true);
    assert.equal(existsSync(outputPath), false);
    assert.equal(runnerCalls, 0);
  } finally {
    setSubagentRunnerForTests(createEchoSubagentRunner("Delegated git summary."));
  }
});

test("git_log_summary returns empty message without subagent when range has no commits", async () => {
  const cwd = createTempGitRepo();

  const result = await executeGitLogSummary({ range: "HEAD~1..HEAD" }, { cwd });
  assert.equal(result.content[0].text, "No commits in range.");
  assert.equal(result.details.empty, true);
  assert.equal(result.details.error, undefined);
});

function captureDelegatedLogs(t) {
  const logs = [];
  const echoRunner = createEchoSubagentRunner();
  setSubagentRunnerForTests(async (request) => {
    const log = request.prompt.split("\nGit output:\n")[1].trim();
    logs.push(log.split(/\r?\n/).map((line) => line.replace(/^\S+ /, "")));
    return echoRunner(request);
  });
  t.after(() => setSubagentRunnerForTests(createEchoSubagentRunner()));
  return logs;
}

test("git_log_summary delegates all available commits for missing and blank ranges in short history", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "one\n", "utf8");
  commitAll(cwd, "first commit");
  writeFileSync(join(cwd, "README.md"), "two\n", "utf8");
  commitAll(cwd, "second commit");
  const logs = captureDelegatedLogs(t);

  for (const params of [{}, { range: " \t " }]) {
    const result = await executeGitLogSummary(params, { cwd });
    assert.equal(result.content[0].text, "Delegated git summary.");
  }
  assert.deepEqual(logs, [
    ["second commit", "first commit"],
    ["second commit", "first commit"],
  ]);
});

test("git_log_summary caps the default log at ten commits but does not cap explicit ranges", async (t) => {
  const cwd = createTempGitRepo();
  const subjects = Array.from({ length: 12 }, (_, index) => `commit ${index + 1}`);
  for (const subject of subjects) {
    writeFileSync(join(cwd, "README.md"), `${subject}\n`, "utf8");
    commitAll(cwd, subject);
  }
  const logs = captureDelegatedLogs(t);

  await executeGitLogSummary({}, { cwd });
  const explicit = await executeGitLogSummary({ range: " HEAD~11..HEAD " }, { cwd });

  const newestFirst = subjects.reverse();
  assert.deepEqual(logs, [newestFirst.slice(0, 10), newestFirst.slice(0, 11)]);
  assert.equal(explicit.details.range, "HEAD~11..HEAD");
});

test("git_log_summary returns empty without delegating when HEAD is unborn", async (t) => {
  const cwd = createTempGitRepo();
  const logs = captureDelegatedLogs(t);

  const result = await executeGitLogSummary({}, { cwd });

  assert.equal(result.content[0].text, "No commits in range.");
  assert.equal(result.details.empty, true);
  assert.deepEqual(logs, []);
});

test("git_log_summary reports a revision git cannot resolve as an error, not an empty range", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "one\n", "utf8");
  commitAll(cwd, "first commit");
  writeFileSync(join(cwd, "README.md"), "two\n", "utf8");
  commitAll(cwd, "second commit");
  const logs = captureDelegatedLogs(t);

  for (const range of ["nosuchrev", "nosuchrev..HEAD", "HEAD~99..HEAD"]) {
    const result = await executeGitLogSummary({ range }, { cwd });
    const escaped = range.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    assert.equal(result.details.error, true, `${range} must be an error result`);
    assert.equal(result.details.empty, undefined, `${range} must not be reported as empty`);
    assert.equal(result.details.range, range);
    assert.match(result.content[0].text, /unknown revision|ambiguous argument|bad revision/i);
    assert.match(result.content[0].text, new RegExp(escaped), "git's stderr must reach the caller");
  }
  assert.deepEqual(logs, []);
});

test("git_log_summary keeps a valid range without commits between its endpoints empty", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "one\n", "utf8");
  commitAll(cwd, "first commit");
  writeFileSync(join(cwd, "README.md"), "two\n", "utf8");
  commitAll(cwd, "second commit");
  const logs = captureDelegatedLogs(t);

  const result = await executeGitLogSummary({ range: "HEAD~1..HEAD~1" }, { cwd });

  assert.equal(result.content[0].text, "No commits in range.");
  assert.equal(result.details.empty, true);
  assert.equal(result.details.error, undefined);
  assert.deepEqual(logs, []);
});

test("git_log_summary reports a missing repository instead of an empty range", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-not-a-repo-"));
  tempRepos.push(cwd);

  const result = await executeGitLogSummary({}, { cwd });

  assert.equal(result.details.error, true);
  assert.match(result.content[0].text, /not a git repository/i);
});

test("git_log_summary keeps a fatal git error instead of calling it an empty range", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "one\n", "utf8");
  commitAll(cwd, "first commit");
  const logs = captureDelegatedLogs(t);
  // A malformed .git/config fails every git call, including the HEAD probe.
  appendFileSync(join(cwd, ".git", "config"), "[bad\n", "utf8");

  const result = await executeGitLogSummary({}, { cwd });

  assert.equal(result.details.error, true);
  assert.equal(result.details.empty, undefined);
  assert.match(result.content[0].text, /bad config/i);
  assert.deepEqual(logs, []);
});

test("git_log_summary returns digest without raw log in response", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "one\n", "utf8");
  commitAll(cwd, "feat: one");
  writeFileSync(join(cwd, "README.md"), "two\n", "utf8");
  commitAll(cwd, "fix: two");

  const result = await executeGitLogSummary({ range: "HEAD~1..HEAD" }, { cwd });
  assert.equal(result.content[0].text, "Delegated git summary.");
  assert.doesNotMatch(result.content[0].text, /feat: one/);
});

test("git_log_summary rejects option-like ranges before git or the subagent can run", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "initial\n", "utf8");
  commitAll(cwd, "initial");
  const outputPath = join(cwd, "log-output.txt");
  let runnerCalls = 0;
  const echoRunner = createEchoSubagentRunner();
  setSubagentRunnerForTests(async (request) => {
    runnerCalls += 1;
    return echoRunner(request);
  });

  try {
    const result = await executeGitLogSummary({ range: ` --output=${outputPath} ` }, { cwd });

    assert.equal(result.content[0].text, "range must not start with '-'.");
    assert.equal(result.details.error, true);
    assert.equal(existsSync(outputPath), false);
    assert.equal(runnerCalls, 0);
  } finally {
    setSubagentRunnerForTests(createEchoSubagentRunner("Delegated git summary."));
  }
});

test("git_blame_summary returns empty message without subagent when blame output is empty", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "empty.txt"), "", "utf8");
  commitAll(cwd, "add empty file");

  const result = await executeGitBlameSummary({ path: "empty.txt" }, { cwd });
  assert.equal(result.content[0].text, "No blame data found for empty.txt.");
  assert.equal(result.details.empty, true);
});

test("git_blame_summary rejects option-like refs before git or the subagent can run", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "initial\n", "utf8");
  commitAll(cwd, "initial");
  let runnerCalls = 0;
  const echoRunner = createEchoSubagentRunner();
  setSubagentRunnerForTests(async (request) => {
    runnerCalls += 1;
    return echoRunner(request);
  });

  try {
    const result = await executeGitBlameSummary(
      { path: "README.md", ref: " --ext-diff " },
      { cwd },
    );

    assert.equal(result.content[0].text, "ref must not start with '-'.");
    assert.equal(result.details.error, true);
    assert.equal(runnerCalls, 0);
  } finally {
    setSubagentRunnerForTests(createEchoSubagentRunner("Delegated git summary."));
  }
});

test("git_blame_summary returns error for missing file without subagent", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");

  const result = await executeGitBlameSummary({ path: "missing.ts" }, { cwd });
  assert.match(result.content[0].text, /missing\.ts|fatal|error/i);
  assert.notEqual(result.content[0].text, "Delegated git summary.");
});

test("git_blame_summary rejects missing and blank path inputs before delegation", async () => {
  for (const params of [{}, { path: "" }, { path: " \t\n" }]) {
    const result = await executeGitBlameSummary(params, {});
    assert.equal(result.content[0].text, "path is required.");
    assert.equal(result.details.error, true);
  }
});

test("git_blame_summary preserves a tracked path with leading whitespace", async () => {
  const cwd = createTempGitRepo();
  const path = " notes.txt";
  writeFileSync(join(cwd, path), "content from the literal path\n", "utf8");
  writeFileSync(join(cwd, path.trim()), "content from the trimmed path\n", "utf8");
  commitAll(cwd, "add both files");

  const echoRunner = createEchoSubagentRunner("Delegated git summary.");
  const prompts = [];
  setSubagentRunnerForTests(async (request) => {
    prompts.push(request.prompt);
    return echoRunner(request);
  });

  try {
    const result = await executeGitBlameSummary({ path }, { cwd });
    assert.equal(result.content[0].text, "Delegated git summary.");
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /content from the literal path/);
    assert.equal(result.details.path, path);
  } finally {
    setSubagentRunnerForTests(echoRunner);
  }
});

test("git_blame_summary returns contributor summary without raw blame", async () => {
  const cwd = createTempGitRepo();
  mkdirSync(join(cwd, "src"), { recursive: true });
  writeFileSync(join(cwd, "src", "index.ts"), "export const x = 1;\n", "utf8");
  commitAll(cwd, "add index");
  writeFileSync(join(cwd, "src", "index.ts"), "export const x = 2;\n", "utf8");
  commitAll(cwd, "update index");

  const result = await executeGitBlameSummary({ path: "src/index.ts" }, { cwd });
  assert.equal(result.content[0].text, "Delegated git summary.");
  assert.doesNotMatch(result.content[0].text, /^[0-9a-f]{7,40}/m);
});

test("git_blame_summary uses blameModel config and lets model parameter override it", async () => {
  const cwd = createTempGitRepo();
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({
      "pi-git-delegate": {
        blameModel: "configured-blame-model",
      },
    }),
    "utf8",
  );
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");

  const configured = await executeGitBlameSummary({ path: "README.md" }, { cwd });
  assert.equal(configured.details.model, "configured-blame-model");

  const overridden = await executeGitBlameSummary({ path: "README.md", model: "override-model" }, { cwd });
  assert.equal(overridden.details.model, "override-model");
});

function writePiGitDelegateSettings(cwd, settings) {
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ "pi-git-delegate": settings }), "utf8");
}

test("git_diff_summary uses diffModel config and lets model parameter override it", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "hello\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "hello world\n", "utf8");
  writePiGitDelegateSettings(cwd, { diffModel: "configured-diff-model", logModel: "configured-log-model" });

  const configured = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });
  assert.equal(configured.content[0].text, "Delegated git summary.");
  assert.equal(configured.details.model, "configured-diff-model");

  const overridden = await executeGitDiffSummary({ ref: "HEAD", model: "override-model" }, { cwd });
  assert.equal(overridden.details.model, "override-model");
});

test("git_log_summary uses logModel config and lets model parameter override it", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "first\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "second\n", "utf8");
  commitAll(cwd, "update README");
  writePiGitDelegateSettings(cwd, { diffModel: "configured-diff-model", logModel: "configured-log-model" });

  const configured = await executeGitLogSummary({ range: "HEAD~1..HEAD" }, { cwd });
  assert.equal(configured.content[0].text, "Delegated git summary.");
  assert.equal(configured.details.model, "configured-log-model");

  const overridden = await executeGitLogSummary({ range: "HEAD~1..HEAD", model: "override-model" }, { cwd });
  assert.equal(overridden.details.model, "override-model");
});

test("all git summary tools preserve per-call provider and model overrides", async () => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "first revision\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "second revision\n", "utf8");
  commitAll(cwd, "update README");
  writeFileSync(join(cwd, "README.md"), "working tree change\n", "utf8");

  const overrides = { provider: "override-provider", model: "override-model" };
  const results = [
    await executeGitDiffSummary({ ref: "HEAD", ...overrides }, { cwd }),
    await executeGitLogSummary({ range: "HEAD~1..HEAD", ...overrides }, { cwd }),
    await executeGitBlameSummary({ path: "README.md", ...overrides }, { cwd }),
  ];

  for (const result of results) {
    assert.equal(result.details.provider, overrides.provider);
    assert.equal(result.details.model, overrides.model);
  }
});

/**
 * Points the agent-scope settings at a temporary directory, so only the project
 * file a test writes is read and a machine's real `~/.pi/agent/settings.json`
 * can neither route a tool nor add a warning.
 */
function useTempAgentDir(t, settings) {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  tempRepos.push(agentDir);
  if (settings !== undefined) {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings), "utf8");
  }
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  return agentDir;
}

test("all git summary tools keep the agent route and report an unreadable project settings file in details only", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "first\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "second\n", "utf8");
  commitAll(cwd, "update README");
  writeFileSync(join(cwd, "README.md"), "working tree change\n", "utf8");
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  const settingsPath = join(cwd, ".pi", "settings.json");
  writeFileSync(settingsPath, "{not-json", "utf8");
  useTempAgentDir(t, {
    "pi-git-delegate": {
      diffModel: "agent-diff-model",
      logModel: "agent-log-model",
      blameModel: "agent-blame-model",
    },
  });

  const results = [
    await executeGitDiffSummary({ ref: "HEAD" }, { cwd }),
    await executeGitLogSummary({ range: "HEAD~1..HEAD" }, { cwd }),
    await executeGitBlameSummary({ path: "README.md" }, { cwd }),
  ];
  const agentModels = ["agent-diff-model", "agent-log-model", "agent-blame-model"];

  results.forEach((result, index) => {
    assert.equal(result.content[0].text, "Delegated git summary.", "the text output must not change");
    assert.equal(result.details.model, agentModels[index], "the agent-dir route stays in effect");
    assert.equal(result.details.warnings.length, 1);
    assert.ok(result.details.warnings[0].includes(settingsPath), "the warning must name the settings path");
    assert.match(result.details.warnings[0], /^Invalid JSON in /);
    assert.doesNotMatch(result.details.warnings[0], /not-json/, "the warning must not carry the settings contents");
  });
});

test("git summary tool details carry no warnings key when the settings files parse", async (t) => {
  const cwd = createTempGitRepo();
  writeFileSync(join(cwd, "README.md"), "first\n", "utf8");
  commitAll(cwd, "initial");
  writeFileSync(join(cwd, "README.md"), "second\n", "utf8");
  writePiGitDelegateSettings(cwd, { diffModel: "configured-diff-model" });
  useTempAgentDir(t);

  const result = await executeGitDiffSummary({ ref: "HEAD" }, { cwd });

  assert.equal(result.content[0].text, "Delegated git summary.");
  assert.deepEqual(result.details, { ref: "HEAD", provider: null, model: "configured-diff-model" });
});
