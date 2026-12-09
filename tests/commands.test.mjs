import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { DEFAULT_GIT_DELEGATE_CONFIG, loadGitDelegateConfig } = await import("../lib/config.ts");
const {
  buildConfigureHelp,
  formatGitDelegateConfig,
  mergeGitDelegateSettings,
  resolveWritableSettingsPath,
  writeGitDelegateSettings,
} = await import("../lib/settings-help.ts");
const { GIT_DELEGATE_COMMANDS, registerGitDelegateCommands } = await import("../lib/register-commands.ts");

test("formatGitDelegateConfig renders null provider/model defaults", () => {
  const text = formatGitDelegateConfig(DEFAULT_GIT_DELEGATE_CONFIG);
  assert.match(text, /"pi-git-delegate"/);
  assert.match(text, /"provider": null/);
  assert.match(text, /"model": null/);
});

test("buildConfigureHelp includes provider/model descriptions and example JSON", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-help-"));
  const help = buildConfigureHelp(cwd, DEFAULT_GIT_DELEGATE_CONFIG);
  assert.match(help, /provider/);
  assert.match(help, /model/);
  assert.match(help, /diffModel/);
  assert.match(help, /logModel/);
  assert.match(help, /blameModel/);
  assert.match(help, /git-delegate:configure/);
  assert.match(help, /"pi-git-delegate"/);
});

test("writeGitDelegateSettings merges into existing settings without clobbering other keys", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-write-"));
  const settingsDir = join(cwd, ".pi");
  mkdirSync(settingsDir, { recursive: true });
  const settingsPath = join(settingsDir, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:pi-git-delegate"] }, null, 2), "utf8");

  writeGitDelegateSettings(settingsPath, DEFAULT_GIT_DELEGATE_CONFIG);
  const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.deepEqual(saved.packages, ["npm:pi-git-delegate"]);
  assert.deepEqual(saved["pi-git-delegate"], DEFAULT_GIT_DELEGATE_CONFIG);
});

test("mergeGitDelegateSettings replaces the pi-git-delegate block", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-merge-"));
  const settingsPath = join(cwd, "settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({ "pi-git-delegate": { diff: { provider: "old", model: "old" } } }, null, 2),
    "utf8",
  );

  const merged = mergeGitDelegateSettings(settingsPath, {
    diff: { provider: "anthropic", model: "haiku" },
    log: { provider: null, model: null },
    blame: { provider: null, model: null },
  });
  assert.deepEqual(merged["pi-git-delegate"].diff, { provider: "anthropic", model: "haiku" });
  assert.deepEqual(merged["pi-git-delegate"].log, { provider: null, model: null });
  rmSync(cwd, { recursive: true, force: true });
});

test("resolveWritableSettingsPath prefers project settings when present", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-target-"));
  const settingsDir = join(cwd, ".pi");
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(join(settingsDir, "settings.json"), "{}", "utf8");

  const target = resolveWritableSettingsPath(cwd);
  assert.equal(target.scope, "project");
  assert.match(target.path, /[\\/]\.pi[\\/]settings\.json$/);
});

test("registerGitDelegateCommands registers configure and status commands", () => {
  const commands = new Map();
  registerGitDelegateCommands({
    registerCommand(name, options) {
      commands.set(name, options);
    },
  });

  assert.equal(commands.size, GIT_DELEGATE_COMMANDS.length);
  for (const command of GIT_DELEGATE_COMMANDS) {
    assert.equal(commands.has(command.name), true);
    assert.equal(typeof commands.get(command.name).handler, "function");
  }
});

async function runConfigure(t, { answers = [], useNullDefaults = false, initialContent } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-configure-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const settingsPath = join(cwd, ".pi", "settings.json");
  const initialSettings = {
    packages: ["npm:pi-git-delegate"],
    "pi-git-delegate": {
      diff: { provider: "old-provider", model: "old-model" },
      log: { provider: "old-provider", model: "old-model" },
      blame: { provider: "old-provider", model: "old-model" },
    },
  };
  const original = initialContent === undefined ? JSON.stringify(initialSettings, null, 2) + "\n" : initialContent;
  if (original !== null) {
    mkdirSync(join(cwd, ".pi"));
    writeFileSync(settingsPath, original, "utf8");
  } else {
    // Point the agent-scope fallback at an empty dir so an absent project file
    // never resolves the write target to the real user settings.
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = join(cwd, "agent-home");
    t.after(() => {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    });
  }

  const prompts = [];
  const confirmations = [];
  const notifications = [];
  const notificationLevels = [];
  const commands = new Map();
  registerGitDelegateCommands({
    registerCommand(name, options) {
      commands.set(name, options);
    },
  });
  await commands.get("git-delegate:configure").handler("", {
    cwd,
    hasUI: true,
    ui: {
      async input(title) {
        return answers[prompts.push(title) - 1];
      },
      async confirm(title) {
        confirmations.push(title);
        return title === "Use null defaults?" ? useNullDefaults : true;
      },
      notify(message, level) {
        notifications.push(message);
        notificationLevels.push(level);
      },
    },
  });
  return {
    prompts,
    confirmations,
    notifications,
    notificationLevels,
    settingsPath,
    original,
    saved: existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : undefined,
  };
}

const routePrompts = ["git_diff_summary", "git_log_summary", "git_blame_summary"].flatMap((tool) => [
  `${tool} provider (empty = null)`,
  `${tool} model (empty = null)`,
]);

for (const [name, answers] of [
  ["the first provider prompt", [undefined]],
  ["the first model prompt", ["openai", undefined]],
  ["a later provider prompt", ["openai", "gpt-5-mini", undefined]],
  ["a later model prompt", ["openai", "gpt-5-mini", "anthropic", undefined]],
]) {
  test(`configure cancels when dismissing ${name}`, async (t) => {
    const result = await runConfigure(t, { answers });
    assert.deepEqual(result.prompts, routePrompts.slice(0, answers.length));
    assert.deepEqual(result.confirmations, ["Use null defaults?"]);
    assert.equal(result.notifications.at(-1), "Settings not saved.");
    assert.equal(result.saved, result.original);
  });
}

test("configure saves blank inputs as null and trims explicit values", async (t) => {
  const result = await runConfigure(t, { answers: ["", " gpt-5-mini ", " anthropic ", "   ", "", ""] });
  assert.deepEqual(result.prompts, routePrompts);
  assert.deepEqual(result.confirmations, ["Use null defaults?", "Save pi-git-delegate settings?"]);
  assert.deepEqual(JSON.parse(result.saved)["pi-git-delegate"], {
    diff: { provider: null, model: "gpt-5-mini" },
    log: { provider: "anthropic", model: null },
    blame: { provider: null, model: null },
  });
});

test("configure can still save all null defaults without route prompts", async (t) => {
  const result = await runConfigure(t, { useNullDefaults: true });
  assert.deepEqual(result.prompts, []);
  assert.deepEqual(result.confirmations, ["Use null defaults?", "Save pi-git-delegate settings?"]);
  assert.deepEqual(JSON.parse(result.saved)["pi-git-delegate"], DEFAULT_GIT_DELEGATE_CONFIG);
});

test("configure keeps unrelated keys of a valid settings file after a save", async (t) => {
  const result = await runConfigure(t, { useNullDefaults: true });
  assert.deepEqual(JSON.parse(result.saved).packages, ["npm:pi-git-delegate"]);
  assert.equal(result.notifications.at(-1), `Saved pi-git-delegate settings to ${result.settingsPath}`);
  assert.equal(result.notificationLevels.at(-1), "info");
});

for (const [label, initialContent] of [
  ["invalid JSON (trailing comma)", '{\n  "theme": "dark",\n}\n'],
  ["a merge conflict marker", '<<<<<<< HEAD\n{"theme":"dark"}\n=======\n{"theme":"light"}\n>>>>>>> branch\n'],
  ["a top-level JSON array", '[\n  { "theme": "dark" }\n]\n'],
  ["a top-level JSON string", '"just a string"\n'],
]) {
  test(`configure refuses to overwrite ${label} and warns without saving`, async (t) => {
    const result = await runConfigure(t, { useNullDefaults: true, initialContent });
    assert.deepEqual(result.confirmations, ["Use null defaults?", "Save pi-git-delegate settings?"]);
    assert.equal(result.saved, result.original);
    assert.equal(
      result.notifications.at(-1),
      `Cannot parse ${result.settingsPath} as a JSON object. The file was left unchanged. Settings not saved.`,
    );
    assert.equal(result.notificationLevels.at(-1), "warning");
    assert.equal(result.notifications.some((message) => message.startsWith("Saved ")), false);
  });
}

test("configure creates an absent settings file with only the pi-git-delegate block", async (t) => {
  const result = await runConfigure(t, { useNullDefaults: true, initialContent: null });
  assert.equal(result.saved, JSON.stringify({ "pi-git-delegate": DEFAULT_GIT_DELEGATE_CONFIG }, null, 2) + "\n");
  assert.equal(result.notifications.at(-1), `Saved pi-git-delegate settings to ${result.settingsPath}`);
  assert.equal(result.notificationLevels.at(-1), "info");
});

/**
 * Runs `/git-delegate:status` in a temporary project and captures its notifications.
 *
 * The agent-scope settings always point at an empty directory, so only the
 * project file under test can produce a warning and a machine's real
 * `~/.pi/agent/settings.json` never leaks into an assertion.
 */
async function runStatus(t, { settingsContent }) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-delegate-status-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const settingsPath = join(cwd, ".pi", "settings.json");
  if (settingsContent !== null) {
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(settingsPath, settingsContent, "utf8");
  }
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(cwd, "agent-home");
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  const notifications = [];
  const commands = new Map();
  registerGitDelegateCommands({
    registerCommand(name, options) {
      commands.set(name, options);
    },
  });
  await commands.get("git-delegate:status").handler("", {
    cwd,
    hasUI: true,
    ui: {
      notify(message, level) {
        notifications.push({ message, level });
      },
    },
  });
  return { notifications, settingsPath, cwd };
}

test("status still reports no active config when the settings file is unreadable", async (t) => {
  const { notifications, settingsPath, cwd } = await runStatus(t, { settingsContent: "{not json" });

  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].level, "warning");
  assert.ok(notifications[0].message.includes(settingsPath), "the warning must name the settings path");
  assert.match(notifications[0].message, /^Invalid JSON in /);
  assert.doesNotMatch(notifications[0].message, /not json/, "the warning must not carry the settings contents");
  assert.equal(notifications[1].level, "info");
  assert.match(notifications[1].message, /Current resolved routes:/);
  assert.equal(notifications[1].message, buildConfigureHelp(cwd, undefined));
});

for (const [label, settingsContent] of [
  ["a top-level JSON array", '[\n  { "diffModel": "array-model" }\n]\n'],
  ["a bare JSON string", '"just a string"\n'],
]) {
  test(`status reports ${label} distinctly from invalid JSON`, async (t) => {
    const { notifications, settingsPath } = await runStatus(t, { settingsContent });

    assert.equal(notifications.length, 2);
    assert.equal(notifications[0].level, "warning");
    assert.equal(
      notifications[0].message,
      `${settingsPath} is not a JSON object. Its pi-git-delegate model routes are ignored.`,
    );
    assert.equal(notifications[1].level, "info");
  });
}

for (const [label, settingsContent] of [
  ["readable", JSON.stringify({ "pi-git-delegate": { diffModel: "configured-diff-model" } })],
  ["absent", null],
]) {
  test(`status output is unchanged when the project settings file is ${label}`, async (t) => {
    const { notifications, cwd } = await runStatus(t, { settingsContent });

    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].level, "info");
    assert.match(notifications[0].message, /Current resolved routes:/);
    assert.equal(
      notifications[0].message,
      buildConfigureHelp(cwd, loadGitDelegateConfig(cwd)),
    );
  });
}
