import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { loadGitDelegateConfig, loadGitDelegateConfigReport, resolveSubagentRoute } = await import("../lib/config.ts");

function writeProjectSettings(cwd, settings) {
  const dir = join(cwd, ".pi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings), "utf8");
}

/** Writes a project settings file verbatim and returns its path, so a test can make it unreadable. */
function writeRawProjectSettings(cwd, content) {
  const dir = join(cwd, ".pi");
  mkdirSync(dir, { recursive: true });
  const settingsPath = join(dir, "settings.json");
  writeFileSync(settingsPath, content, "utf8");
  return settingsPath;
}

function writeAgentSettings(agentDir, settings) {
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings), "utf8");
}

function withAgentDir(agentDir, run) {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    return run();
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  }
}

test("loadGitDelegateConfig reads diffModel shorthand for git_diff_summary routing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diffModel: "haiku",
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config, {
    diff: { provider: null, model: "haiku" },
    log: { provider: null, model: null },
    blame: { provider: null, model: null },
  });
  assert.deepEqual(resolveSubagentRoute("git_diff_summary", config), {
    provider: undefined,
    model: "haiku",
  });
});

test("loadGitDelegateConfig prefers explicit diff route over diffModel shorthand", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diffModel: "haiku",
      diff: { provider: "anthropic", model: "sonnet" },
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config?.diff, { provider: "anthropic", model: "sonnet" });
});

test("loadGitDelegateConfig keeps explicit null diff route over diffModel shorthand", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diffModel: "haiku",
      diff: { provider: null, model: null },
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config?.diff, { provider: null, model: null });
});

test("loadGitDelegateConfig falls back to diffModel when the nested diff route is malformed", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diff: ["not", "a route"],
      diffModel: "fallback-model",
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config?.diff, { provider: null, model: "fallback-model" });
  assert.deepEqual(resolveSubagentRoute("git_diff_summary", config), {
    provider: undefined,
    model: "fallback-model",
  });
});

test("loadGitDelegateConfig reads logModel shorthand for git_log_summary routing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      logModel: "gpt-4.1-mini",
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config?.log, { provider: null, model: "gpt-4.1-mini" });
  assert.deepEqual(resolveSubagentRoute("git_log_summary", config), {
    provider: undefined,
    model: "gpt-4.1-mini",
  });
});

test("loadGitDelegateConfig reads blameModel shorthand for git_blame_summary routing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      blameModel: "gemini-2.5-flash",
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config?.blame, { provider: null, model: "gemini-2.5-flash" });
  assert.deepEqual(resolveSubagentRoute("git_blame_summary", config), {
    provider: undefined,
    model: "gemini-2.5-flash",
  });
});

test("loadGitDelegateConfig reads nested provider/model routes", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diff: { provider: "anthropic", model: "haiku" },
      log: { provider: "openai", model: "gpt-4.1-mini" },
      blame: { provider: null, model: null },
    },
  });

  const config = loadGitDelegateConfig(cwd);
  assert.deepEqual(config, {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: null, model: null },
  });
});

test("resolveSubagentRoute uses config provider/model when override is absent", () => {
  const config = {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: null, model: null },
  };
  assert.deepEqual(resolveSubagentRoute("git_diff_summary", config), {
    provider: "anthropic",
    model: "haiku",
  });
  assert.deepEqual(resolveSubagentRoute("git_log_summary", config), {
    provider: "openai",
    model: "gpt-4.1-mini",
  });
  assert.equal(resolveSubagentRoute("git_blame_summary", config), undefined);
});

test("resolveSubagentRoute prefers parameter override over config", () => {
  const config = {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: "google", model: "gemini-2.5-flash" },
  };
  assert.deepEqual(
    resolveSubagentRoute("git_diff_summary", config, {
      provider: "openai",
      model: "override-model",
    }),
    {
      provider: "openai",
      model: "override-model",
    },
  );
});

test("resolveSubagentRoute uses only model override when provider is absent", () => {
  const config = {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: "google", model: "gemini-2.5-flash" },
  };
  assert.deepEqual(
    resolveSubagentRoute("git_diff_summary", config, { model: "override-only-model" }),
    { provider: undefined, model: "override-only-model" },
  );
});

test("resolveSubagentRoute uses only provider override when model is absent", () => {
  const config = {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: "google", model: "gemini-2.5-flash" },
  };
  assert.deepEqual(
    resolveSubagentRoute("git_log_summary", config, { provider: "override-only-provider" }),
    { provider: "override-only-provider", model: undefined },
  );
});

test("resolveSubagentRoute falls back to config when override fields are empty or whitespace", () => {
  const config = {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: "openai", model: "gpt-4.1-mini" },
    blame: { provider: "google", model: "gemini-2.5-flash" },
  };
  assert.deepEqual(
    resolveSubagentRoute("git_diff_summary", config, { provider: "  ", model: "" }),
    { provider: "anthropic", model: "haiku" },
  );
  assert.deepEqual(
    resolveSubagentRoute("git_blame_summary", config, { model: "  " }),
    { provider: "google", model: "gemini-2.5-flash" },
  );
});

test("loadGitDelegateConfig prefers project settings over agent-dir settings", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  writeProjectSettings(cwd, {
    "pi-git-delegate": {
      diffModel: "project-diff-model",
    },
  });
  writeAgentSettings(agentDir, {
    "pi-git-delegate": {
      diffModel: "agent-diff-model",
      logModel: "agent-log-model",
    },
  });

  withAgentDir(agentDir, () => {
    const config = loadGitDelegateConfig(cwd);
    assert.deepEqual(config?.diff, { provider: null, model: "project-diff-model" });
    assert.notEqual(config?.log?.model, "agent-log-model");
    assert.deepEqual(config?.log, { provider: null, model: null });
  });
});

test("loadGitDelegateConfig falls back to agent-dir settings when project settings are missing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  writeAgentSettings(agentDir, {
    "pi-git-delegate": {
      logModel: "agent-log-model",
    },
  });

  withAgentDir(agentDir, () => {
    const config = loadGitDelegateConfig(cwd);
    assert.deepEqual(config?.log, { provider: null, model: "agent-log-model" });
  });
});

test("loadGitDelegateConfig returns undefined when neither project nor agent settings exist", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  mkdirSync(agentDir, { recursive: true });

  withAgentDir(agentDir, () => {
    assert.equal(loadGitDelegateConfig(cwd), undefined);
  });
});

test("loadGitDelegateConfig ignores invalid project JSON and falls back to agent settings", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  const settingsPath = writeRawProjectSettings(cwd, "{not-json");
  writeAgentSettings(agentDir, {
    "pi-git-delegate": {
      blameModel: "agent-blame-model",
    },
  });

  withAgentDir(agentDir, () => {
    const config = loadGitDelegateConfig(cwd);
    assert.deepEqual(config?.blame, { provider: null, model: "agent-blame-model" });

    const report = loadGitDelegateConfigReport(cwd);
    assert.deepEqual(report.config, config);
    assert.equal(report.warnings.length, 1, "exactly one unreadable file was consulted");
    assert.ok(report.warnings[0].includes(settingsPath), "the warning must name the settings path");
    assert.match(report.warnings[0], /Invalid JSON in /);
    assert.doesNotMatch(report.warnings[0], /not-json/, "the warning must not carry the settings contents");
  });
});

test("loadGitDelegateConfig ignores invalid agent JSON when project settings are missing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  mkdirSync(agentDir, { recursive: true });
  const agentSettingsPath = join(agentDir, "settings.json");
  writeFileSync(agentSettingsPath, "{broken", "utf8");

  withAgentDir(agentDir, () => {
    assert.equal(loadGitDelegateConfig(cwd), undefined);

    const report = loadGitDelegateConfigReport(cwd);
    assert.equal(report.config, undefined);
    assert.equal(report.warnings.length, 1);
    assert.ok(report.warnings[0].includes(agentSettingsPath));
    assert.match(report.warnings[0], /Invalid JSON in /);
  });
});

test("loadGitDelegateConfigReport stays silent when no settings file exists", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  mkdirSync(agentDir, { recursive: true });

  withAgentDir(agentDir, () => {
    assert.deepEqual(loadGitDelegateConfigReport(cwd), { config: undefined, warnings: [] });
  });
});

test("loadGitDelegateConfigReport stays silent when both settings files parse", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  writeProjectSettings(cwd, { "pi-git-delegate": { diffModel: "project-diff-model" } });
  writeAgentSettings(agentDir, { "pi-git-delegate": { logModel: "agent-log-model" } });

  withAgentDir(agentDir, () => {
    const report = loadGitDelegateConfigReport(cwd);
    assert.deepEqual(report.warnings, []);
    assert.deepEqual(report.config?.diff, { provider: null, model: "project-diff-model" });
  });
});

for (const [label, content] of [
  ["a top-level JSON array", '[\n  { "diffModel": "array-model" }\n]\n'],
  ["a bare JSON string", '"just a string"\n'],
]) {
  test(`loadGitDelegateConfigReport reports ${label} distinctly from invalid JSON`, () => {
    const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
    const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
    const settingsPath = writeRawProjectSettings(cwd, content);
    writeAgentSettings(agentDir, { "pi-git-delegate": { logModel: "agent-log-model" } });

    withAgentDir(agentDir, () => {
      const report = loadGitDelegateConfigReport(cwd);
      assert.deepEqual(report.config?.log, { provider: null, model: "agent-log-model" });
      assert.equal(report.warnings.length, 1);
      assert.ok(report.warnings[0].includes(settingsPath));
      assert.match(report.warnings[0], / is not a JSON object\. Its pi-git-delegate model routes are ignored\.$/);
      assert.doesNotMatch(report.warnings[0], /Invalid JSON in /);
      assert.doesNotMatch(report.warnings[0], /array-model|just a string/);
    });
  });
}

test("loadGitDelegateConfigReport warns once per unreadable file it consults", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  const projectSettingsPath = writeRawProjectSettings(cwd, "{not-json");
  mkdirSync(agentDir, { recursive: true });
  const agentSettingsPath = join(agentDir, "settings.json");
  writeFileSync(agentSettingsPath, '"not an object"', "utf8");

  withAgentDir(agentDir, () => {
    const report = loadGitDelegateConfigReport(cwd);
    assert.equal(report.config, undefined);
    assert.equal(report.warnings.length, 2);
    assert.ok(report.warnings[0].includes(projectSettingsPath));
    assert.ok(report.warnings[1].includes(agentSettingsPath));
  });
});

test("loadGitDelegateConfigReport does not read the agent file when the project file routes", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-config-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-git-delegate-agent-"));
  writeProjectSettings(cwd, { "pi-git-delegate": { diffModel: "project-diff-model" } });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), "{broken", "utf8");

  withAgentDir(agentDir, () => {
    const report = loadGitDelegateConfigReport(cwd);
    assert.deepEqual(report.warnings, []);
    assert.deepEqual(report.config?.diff, { provider: null, model: "project-diff-model" });
  });
});

test("resolveSubagentRoute returns undefined when neither config nor override is set", () => {
  assert.equal(resolveSubagentRoute("git_diff_summary", undefined), undefined);
  assert.equal(
    resolveSubagentRoute("git_log_summary", {
      diff: { provider: null, model: null },
      log: { provider: null, model: null },
      blame: { provider: null, model: null },
    }),
    undefined,
  );
  assert.equal(
    resolveSubagentRoute("git_blame_summary", undefined, { provider: "  ", model: "  " }),
    undefined,
  );
});
