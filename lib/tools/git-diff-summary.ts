import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { rejectOptionLikeRevision } from "../git-args.ts";
import { runGit } from "../git-exec.ts";
import {
  createGitSummaryPipelineOptions,
  executeGitSummaryPipeline,
  type GitSummaryToolParams,
} from "../git-summary-pipeline.ts";
import { textResult, type ToolTextResult } from "../tool-result.ts";
import { DIFF_SUMMARY_PROMPT } from "../prompts.ts";

export interface GitDiffSummaryParams extends GitSummaryToolParams {
  ref?: string;
}

/**
 * Paths named in the untracked disclosure. The count is always the real one, so
 * a large untracked tree still costs the parent session one bounded line.
 */
const UNTRACKED_PATH_LIMIT = 10;

/** The clean tracked tree answer, also used when the untracked listing fails. */
const NO_CHANGES_MESSAGE = "No changes found.";

export async function executeGitDiffSummary(
  params: GitDiffSummaryParams,
  ctx: ExtensionContext,
  signal?: AbortSignal,
) {
  const ref = params.ref?.trim() || "HEAD";
  const invalidRef = rejectOptionLikeRevision(ref, "ref");
  if (invalidRef) return invalidRef;

  const details = { ref };
  return executeGitSummaryPipeline(
    createGitSummaryPipelineOptions(
      ctx,
      params,
      signal,
      {
        toolName: "git_diff_summary",
        gitArgs: ["diff", ref],
        summaryPrompt: DIFF_SUMMARY_PROMPT,
        details,
        gitFailureLabel: "git diff",
        emptyMessage: NO_CHANGES_MESSAGE,
        onEmpty: () => describeUntrackedFiles(ctx.cwd, ref, details),
      },
    ),
  );
}

/**
 * Names the untracked files a plain `git diff` cannot report, without delegating.
 *
 * `git diff <ref>` never lists untracked files, so a clean tracked tree with new
 * files in the working directory used to answer `No changes found.` and the
 * parent session concluded nothing had changed. The listing is read-only and the
 * paths never reach a subagent, so the disclosure costs no model call; the path
 * list is capped for the same context-hygiene reason the raw diff is.
 *
 * Returns `undefined` when there is nothing to disclose, which keeps the
 * pipeline's own `No changes found.` result and details untouched. A failing
 * `git ls-files` must not turn a clean diff into an error either: the caller
 * still gets the clean-tree answer, with the failure kept in details only.
 */
function describeUntrackedFiles(
  cwd: string,
  ref: string,
  details: Record<string, unknown>,
): ToolTextResult | undefined {
  const listing = runGit(["ls-files", "--others", "--exclude-standard", "--"], cwd);
  if (listing.status !== 0 || listing.error) {
    return textResult(NO_CHANGES_MESSAGE, {
      ...details,
      empty: true,
      untrackedError:
        listing.error ||
        listing.stderr ||
        `git ls-files failed with exit code ${listing.status}`,
    });
  }

  const paths = listing.stdout ? listing.stdout.split(/\r?\n/) : [];
  if (paths.length === 0) return undefined;

  const listed = paths.slice(0, UNTRACKED_PATH_LIMIT);
  const hidden = paths.length - listed.length;
  return textResult(
    `No tracked changes against ${ref}. ${paths.length} untracked file(s) are not part of a diff summary: ` +
      `${listed.join(", ")}${hidden > 0 ? ` (and ${hidden} more)` : ""}.`,
    { ...details, empty: true, untracked: { count: paths.length, paths: listed } },
  );
}
