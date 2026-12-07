import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { rejectOptionLikeRevision } from "../git-args.ts";
import { runGit } from "../git-exec.ts";
import {
  createGitSummaryPipelineOptions,
  executeGitSummaryPipeline,
  type GitSummaryToolParams,
} from "../git-summary-pipeline.ts";
import { textResult } from "../tool-result.ts";
import { LOG_SUMMARY_PROMPT } from "../prompts.ts";

export interface GitLogSummaryParams extends GitSummaryToolParams {
  range?: string;
}

export async function executeGitLogSummary(
  params: GitLogSummaryParams,
  ctx: ExtensionContext,
  signal?: AbortSignal,
) {
  const range = params.range?.trim() ?? "";
  const invalidRange = rejectOptionLikeRevision(range, "range");
  if (invalidRange) return invalidRange;

  const details = { range: range || "HEAD" };
  return executeGitSummaryPipeline(
    createGitSummaryPipelineOptions(
      ctx,
      params,
      signal,
      {
        toolName: "git_log_summary",
        gitArgs: range
          ? ["log", "--oneline", range]
          : ["log", "--oneline", "-n", "10", "HEAD", "--"],
        summaryPrompt: LOG_SUMMARY_PROMPT,
        details,
        gitFailureLabel: "git log",
        emptyMessage: "No commits in range.",
        onGitFailure: () => {
          if (hasNoCommitsYet(ctx.cwd)) {
            return textResult("No commits in range.", { ...details, empty: true });
          }
          return undefined;
        },
      },
    ),
  );
}

/**
 * True only when the repository itself has no commits yet: the single `git log`
 * failure that is an empty range rather than a caller mistake.
 *
 * Git names that state for a bare `git log` ("your current branch ... does not
 * have any commits yet"), but this tool always passes a revision, so git reports
 * the same unborn HEAD as `bad revision 'HEAD'` (default path) or
 * `ambiguous argument '<range>'` (explicit range): exactly the wording a
 * mistyped revision produces. HEAD is therefore probed instead of the stderr
 * text, and `unknown revision`, `bad revision` or `needed single revision` in a
 * repository that does have commits falls through to the normal failure path so
 * git's stderr and exit status reach the caller.
 *
 * The probe is decided by exit status and stderr, never by Git's wording: with
 * `--quiet`, an unborn HEAD is the only silent failure, so a fatal problem
 * (missing repository, malformed `.git/config`, unreadable HEAD) keeps its own
 * message, while a localized Git cannot turn it into an empty range. The
 * repository is then confirmed with a call that reads the git directory, so a
 * silent failure outside a repository is still a failure rather than an empty
 * range, and a git that could not be spawned at all is one too.
 */
function hasNoCommitsYet(cwd: string): boolean {
  const head = runGit(["rev-parse", "--verify", "--quiet", "HEAD"], cwd);
  if (head.error || head.status === 0 || head.stderr) return false;
  const repository = runGit(["rev-parse", "--git-dir"], cwd);
  return repository.status === 0 && !repository.error;
}
