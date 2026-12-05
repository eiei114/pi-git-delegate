import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";

export interface SubagentRequest {
  cwd: string;
  prompt: string;
  provider?: string;
  model?: string;
  signal?: AbortSignal;
}

export interface SubagentResult {
  exitCode: number;
  outputText: string;
  stderr: string;
  aborted?: boolean;
}

export type SubagentRunner = (request: SubagentRequest) => Promise<SubagentResult>;

let runnerOverride: SubagentRunner | undefined;

export function setSubagentRunnerForTests(runner: SubagentRunner | undefined): void {
  runnerOverride = runner;
}

export function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }

  const execName = path.basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) {
    return { command: process.execPath, args };
  }

  return { command: "pi", args };
}

export function getFinalOutput(messages: Message[]): string {
  const assistantTexts: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (block.type === "text") assistantTexts.push(block.text);
    }
  }

  return assistantTexts.join("\n").trim();
}

const UNPARSEABLE_EXCERPT_LIMIT = 120;

function sanitizeStdoutExcerpt(line: string): string {
  // Strip control characters so a provider banner cannot flood or reformat the tool result.
  const stripped = line.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  return stripped.length > UNPARSEABLE_EXCERPT_LIMIT
    ? `${stripped.slice(0, UNPARSEABLE_EXCERPT_LIMIT)}...`
    : stripped;
}

export async function runSubagent(request: SubagentRequest): Promise<SubagentResult> {
  if (runnerOverride) {
    return runnerOverride(request);
  }

  const args: string[] = ["--mode", "json", "-p", "--no-session"];
  if (request.provider) {
    args.push("--provider", request.provider);
  }
  if (request.model) {
    args.push("--model", request.model);
  }
  args.push(request.prompt);

  let stderr = "";
  let aborted = false;
  let unparseableLineCount = 0;
  let firstUnparseableLine: string | undefined;
  const messages: Message[] = [];
  const stdoutChunks: Buffer[] = [];

  const exitCode = await new Promise<number>((resolve) => {
    const invocation = getPiInvocation(args);
    const proc = spawn(invocation.command, invocation.args, {
      cwd: request.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const processLine = (line: string) => {
      if (!line.trim()) return;
      let event: { type?: string; message?: Message };
      try {
        event = JSON.parse(line) as { type?: string; message?: Message };
      } catch {
        unparseableLineCount += 1;
        if (firstUnparseableLine === undefined) firstUnparseableLine = line;
        return;
      }

      if (event.type === "message_end" && event.message) {
        messages.push(event.message);
      }
    };

    proc.stdout.on("data", (data) => {
      stdoutChunks.push(data);
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      const output = Buffer.concat(stdoutChunks).toString("utf8");
      for (const line of output.split("\n")) processLine(line);
      resolve(code ?? 0);
    });

    proc.on("error", (error) => {
      stderr += error.message;
      resolve(1);
    });

    if (request.signal) {
      const kill = () => {
        aborted = true;
        proc.kill("SIGTERM");
        setTimeout(() => {
          if (!proc.killed) proc.kill("SIGKILL");
        }, 5000);
      };
      if (request.signal.aborted) kill();
      else request.signal.addEventListener("abort", kill, { once: true });
    }
  });

  if (aborted) {
    return { exitCode, outputText: getFinalOutput(messages), stderr, aborted: true };
  }

  if (exitCode !== 0 && !getFinalOutput(messages)) {
    const message = stderr.trim() || "Failed to run subagent. Ensure `pi` is available in PATH.";
    return { exitCode, outputText: "", stderr: message };
  }

  if (exitCode === 0 && messages.length === 0 && unparseableLineCount > 0) {
    const excerpt = sanitizeStdoutExcerpt(firstUnparseableLine ?? "");
    let message =
      `Subagent stream was not JSON: dropped ${unparseableLineCount} unparseable stdout ` +
      `line(s) and saw no message_end event. First unparseable line: "${excerpt}"`;
    if (stderr.trim()) message += `\nSubagent stderr: ${stderr.trim()}`;
    return { exitCode, outputText: "", stderr: message };
  }

  return {
    exitCode,
    outputText: getFinalOutput(messages),
    stderr,
  };
}

export function createEchoSubagentRunner(summaryText = "Delegated git summary."): SubagentRunner {
  return async () => ({
    exitCode: 0,
    outputText: summaryText,
    stderr: "",
  });
}
