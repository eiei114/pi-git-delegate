import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { getFinalOutput, getPiInvocation, runSubagent, scheduleTerminationEscalation } = await import(
  "../lib/subagent-runner.ts"
);

// Runs runSubagent against a temporary fake `pi` script instead of the real CLI:
// getPiInvocation reuses argv[1] when it points to a real file, so the spawned
// child is `node <fake script> ...` and never touches a real model.
async function runWithFakePi(scriptSource, { abortAfterMs, signal } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-git-delegate-runner-"));
  const script = join(dir, "fake-pi.mjs");
  writeFileSync(script, scriptSource, "utf8");
  const originalArgv = process.argv;
  process.argv = [originalArgv[0], script];
  const controller = new AbortController();
  const abortTimer =
    abortAfterMs === undefined ? undefined : setTimeout(() => controller.abort(), abortAfterMs);
  try {
    return await runSubagent({
      cwd: dir,
      prompt: "summarize",
      signal: signal ?? controller.signal,
    });
  } finally {
    if (abortTimer !== undefined) clearTimeout(abortTimer);
    process.argv = originalArgv;
    rmSync(dir, { recursive: true, force: true });
  }
}

// Injectable timer so escalation is testable without real waits or POSIX signal
// trapping (the Windows CI job runs the same suite).
function createFakeTimer() {
  const pending = new Map();
  let nextHandle = 1;
  return {
    timer: {
      setTimeout(callback, ms) {
        const handle = nextHandle++;
        pending.set(handle, { callback, ms });
        return handle;
      },
      clearTimeout(handle) {
        pending.delete(handle);
      },
    },
    fireAll() {
      const entries = [...pending.values()];
      pending.clear();
      for (const { callback } of entries) callback();
    },
    delays() {
      return [...pending.values()].map(({ ms }) => ms);
    },
    get pendingCount() {
      return pending.size;
    },
  };
}

function createStubProc({ exitCode = null, signalCode = null } = {}) {
  const signals = [];
  return {
    exitCode,
    signalCode,
    signals,
    kill(signal) {
      signals.push(signal);
      return true;
    },
  };
}

test("scheduleTerminationEscalation sends SIGKILL when the child is still running after the grace window", () => {
  const proc = createStubProc();
  const fake = createFakeTimer();

  scheduleTerminationEscalation(proc, { graceMs: 5000, timer: fake.timer });
  assert.deepEqual(proc.signals, []);
  assert.deepEqual(fake.delays(), [5000]);

  fake.fireAll();
  assert.deepEqual(proc.signals, ["SIGKILL"]);
});

test("scheduleTerminationEscalation defaults to a five-second grace window", () => {
  const proc = createStubProc();
  const fake = createFakeTimer();

  scheduleTerminationEscalation(proc, { timer: fake.timer });

  assert.deepEqual(fake.delays(), [5000]);
});

test("scheduleTerminationEscalation sends no signal when the child exited with a code", () => {
  const proc = createStubProc({ exitCode: 0 });
  const fake = createFakeTimer();

  scheduleTerminationEscalation(proc, { graceMs: 10, timer: fake.timer });
  fake.fireAll();

  assert.deepEqual(proc.signals, []);
});

test("scheduleTerminationEscalation sends no signal when the child was closed by a signal", () => {
  const proc = createStubProc({ signalCode: "SIGTERM" });
  const fake = createFakeTimer();

  scheduleTerminationEscalation(proc, { graceMs: 10, timer: fake.timer });
  fake.fireAll();

  assert.deepEqual(proc.signals, []);
});

test("scheduleTerminationEscalation cancel clears the pending escalation", () => {
  const proc = createStubProc();
  const fake = createFakeTimer();

  const cancel = scheduleTerminationEscalation(proc, { graceMs: 10, timer: fake.timer });
  assert.equal(fake.pendingCount, 1);
  cancel();
  assert.equal(fake.pendingCount, 0);

  fake.fireAll();
  assert.deepEqual(proc.signals, []);
});

test("runSubagent removes its abort listener when the child closes", async () => {
  const controller = new AbortController();
  for (let i = 0; i < 3; i += 1) {
    const result = await runWithFakePi("process.exit(0);\n", { signal: controller.signal });
    assert.equal(result.exitCode, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
});

test("getFinalOutput joins assistant text blocks and ignores non-text content", () => {
  const output = getFinalOutput([
    {
      role: "user",
      content: [{ type: "text", text: "ignored user text" }],
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "first part" },
        { type: "tool_use", name: "ignored", input: {} },
        { type: "text", text: "second part" },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "final answer" }],
    },
  ]);

  assert.equal(output, "first part\nsecond part\nfinal answer");
});

test("getFinalOutput returns an empty string when no assistant text exists", () => {
  assert.equal(getFinalOutput([]), "");
  assert.equal(
    getFinalOutput([
      {
        role: "assistant",
        content: [{ type: "tool_use", name: "noop", input: {} }],
      },
    ]),
    "",
  );
});

test("getPiInvocation reuses the current script when argv[1] points to a real file", () => {
  const currentScript = process.argv[1];
  assert.ok(currentScript);
  assert.ok(existsSync(currentScript));

  const invocation = getPiInvocation(["--mode", "json"]);

  assert.equal(invocation.command, process.execPath);
  assert.deepEqual(invocation.args, [currentScript, "--mode", "json"]);
});

test("getPiInvocation falls back to pi for generic node runtimes without a real script", () => {
  const originalArgv = process.argv;
  const originalExecPath = process.execPath;

  try {
    process.argv = [originalArgv[0], "/definitely/missing/pi-git-delegate-test-script.mjs"];
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: process.platform === "win32" ? "C:\\Program Files\\nodejs\\node.exe" : "/usr/bin/node",
    });

    assert.deepEqual(getPiInvocation(["--mode", "json", "-p"]), {
      command: "pi",
      args: ["--mode", "json", "-p"],
    });
  } finally {
    process.argv = originalArgv;
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: originalExecPath,
    });
  }
});

test("getPiInvocation keeps the current executable for non-generic runtimes", () => {
  const originalArgv = process.argv;
  const originalExecPath = process.execPath;
  const customExecPath =
    process.platform === "win32" ? "C:\\Tools\\pi.exe" : "/usr/local/bin/pi";

  try {
    process.argv = [originalArgv[0], "/definitely/missing/pi-git-delegate-test-script.mjs"];
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: customExecPath,
    });

    assert.deepEqual(getPiInvocation(["--provider", "anthropic"]), {
      command: customExecPath,
      args: ["--provider", "anthropic"],
    });
  } finally {
    process.argv = originalArgv;
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: originalExecPath,
    });
  }
});

test("runSubagent marks a run cancelled when the abort signal kills the child", async () => {
  const result = await runWithFakePi("setInterval(() => {}, 1000);\n", { abortAfterMs: 200 });

  assert.equal(result.aborted, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.outputText, "");
});

test("runSubagent leaves a non-cancelled text-less exit unmarked", async () => {
  const event = {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "tool_use", name: "noop", input: {} }] },
  };
  const result = await runWithFakePi(
    `process.stdout.write(${JSON.stringify(JSON.stringify(event))} + "\\n");\n`,
  );

  assert.equal(result.aborted, undefined);
  assert.equal(result.exitCode, 0);
  assert.equal(result.outputText, "");
});

test("runSubagent reports a non-JSON stdout stream with an excerpt instead of a blank summary", async () => {
  const result = await runWithFakePi(
    'process.stdout.write("Warning: provider banner, not JSON\\nsecond junk line\\n");\n',
  );

  assert.equal(result.aborted, undefined);
  assert.equal(result.exitCode, 0);
  assert.equal(result.outputText, "");
  assert.match(result.stderr, /Subagent stream was not JSON/);
  assert.match(result.stderr, /dropped 2 unparseable stdout line\(s\)/);
  assert.match(result.stderr, /First unparseable line: "Warning: provider banner, not JSON"/);
  assert.doesNotMatch(result.stderr, /second junk line/);
});

test("runSubagent keeps the summary when a mixed stream contains junk plus a message_end", async () => {
  const event = {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Mixed stream summary." }] },
  };
  const result = await runWithFakePi(
    `process.stdout.write("provider warning\\n" + ${JSON.stringify(JSON.stringify(event))} + "\\ntruncated chunk");\n`,
  );

  assert.equal(result.exitCode, 0);
  assert.equal(result.outputText, "Mixed stream summary.");
  assert.equal(result.stderr, "");
});

test("runSubagent keeps the stderr-or-fallback error for a non-zero exit with junk stdout", async () => {
  const withStderr = await runWithFakePi(
    'process.stdout.write("not JSON\\n"); process.stderr.write("boom\\n"); process.exit(1);\n',
  );
  assert.equal(withStderr.exitCode, 1);
  assert.equal(withStderr.outputText, "");
  assert.equal(withStderr.stderr, "boom");

  const withoutStderr = await runWithFakePi(
    'process.stdout.write("not JSON\\n"); process.exit(1);\n',
  );
  assert.equal(withoutStderr.exitCode, 1);
  assert.equal(withoutStderr.stderr, "Failed to run subagent. Ensure `pi` is available in PATH.");
});

test("runSubagent caps the excerpt and strips control characters from the offending line", async () => {
  const banner = `\u0000\u001b${"A".repeat(500)}\u0007`;
  const result = await runWithFakePi(
    `process.stdout.write(${JSON.stringify(banner)} + "\\n");\n`,
  );

  assert.match(result.stderr, /Subagent stream was not JSON/);
  const excerpt = result.stderr.match(/First unparseable line: "([^"]*)"/)?.[1];
  assert.ok(excerpt);
  assert.equal(excerpt, `${"A".repeat(120)}...`);
  assert.doesNotMatch(result.stderr, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.doesNotMatch(result.stderr, /A{121}/);
});

test("runSubagent keeps the plain empty result when stdout is blank and nothing was dropped", async () => {
  const result = await runWithFakePi('process.stdout.write("\\n  \\n");\n');

  assert.equal(result.exitCode, 0);
  assert.equal(result.outputText, "");
  assert.equal(result.stderr, "");
});

test("runSubagent appends real stderr to the non-JSON diagnostic when both exist", async () => {
  const result = await runWithFakePi(
    'process.stdout.write("not JSON\\n"); process.stderr.write("provider warning\\n");\n',
  );

  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /Subagent stream was not JSON/);
  assert.match(result.stderr, /Subagent stderr: provider warning/);
});
