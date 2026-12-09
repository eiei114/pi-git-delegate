# Examples

Pi Git Delegate ships typed tools for delegating heavy git read operations to subagents.

## Extension

`extensions/index.ts` registers:

- `git_diff_summary`
- `git_log_summary`
- `git_blame_summary`
- `/git-delegate:configure`
- `/git-delegate:status`

Try it locally:

```bash
pi -e .
```

Then ask Pi in chat to use a tool. Pi calls them from your request; the JSON
notation below only shows the arguments each tool accepts.

```txt
Summarize the changes since HEAD~3, including uncommitted tracked changes, with git_diff_summary (ref HEAD~3).
Give me a digest of the commits in HEAD~5..HEAD with git_log_summary.
Who has contributed to lib/config.ts? Use git_blame_summary.
```

Equivalent tool arguments:

```txt
git_diff_summary   { ref: "HEAD~3" }
git_log_summary    { range: "HEAD~5..HEAD" }
git_blame_summary  { path: "lib/config.ts" }
```

Each tool runs one fixed Git command, so the arguments mean exactly what that
command means:

- `ref` on `git_diff_summary` is passed to `git diff <ref>`. It compares the
  working tree with that commit, so the summary covers every change since then
  **and** any uncommitted changes to tracked files. It is not a "last N commits"
  range; for committed-only history use `git_log_summary`. A diff never lists
  untracked files; when the tracked tree is clean, `git_diff_summary` names them
  itself instead (see [Failure recovery](#failure-recovery-and-retry-boundaries)).
- `git_blame_summary` reports the last commit to each line that still exists in
  the file. It is a contributor summary, not the file's most recent commit: a
  commit that only deletes lines does not appear in the blame output.

## Settings

Configure per-tool subagent models:

```txt
/git-delegate:configure
/git-delegate:status
```

Manual example for `.pi/settings.json`:

```json
{
  "pi-git-delegate": {
    "diff": { "provider": "anthropic", "model": "claude-haiku-4-5" },
    "log": { "provider": null, "model": null },
    "blame": { "provider": null, "model": null }
  }
}
```

Model-only shorthand is also supported (uses the session provider):

```json
{
  "pi-git-delegate": {
    "diffModel": "claude-haiku-4-5",
    "logModel": "gpt-4.1-mini",
    "blameModel": "gemini-2.5-flash"
  }
}
```

`null` uses the current session provider/model.

Every id above must exist in your Pi catalog. `pi --list-models <pattern>`
lists the ids with their owning provider, for example `claude-haiku-4-5` on
`anthropic`. Settings load without validating ids, so a typo only surfaces as
a `Model "..." not found` warning when the subagent starts.

A settings file that exists but cannot be parsed as a JSON object (invalid JSON,
a top-level value that is not an object, or a read failure) is reported rather
than read as "no configuration": its routes are dropped, the agent-level
`~/.pi/agent/settings.json` file is used instead, and `/git-delegate:status`
prints one warning naming the absolute path and the parse error. The same
warnings appear in each tool result's `details.warnings`; tool text output is
unchanged. A missing settings file stays silent.

## Failure recovery and retry boundaries

The delegated tools are read-only, but each call has two separate steps:

1. The extension runs the local `git` command in the current working directory.
2. Only when that command succeeds with non-empty output does it start a `pi`
   subagent to summarize that output.

If Git exits non-zero, the tool normally returns Git's stderr (or stdout when
stderr is empty) and does **not** start a subagent. The log tool reports a
repository that has no commits yet as the normal `No commits in range.` result,
but, in a repository with commits, a range Git cannot resolve — a mistyped
revision, for example — is returned as Git's own error. Other common causes such
as a missing repository, invalid revision, or missing blame path must be fixed
in the working directory or tool arguments before retrying. An empty successful
result (for example, no diff) is also returned directly without delegation.

An empty `git diff` is reported either as `No changes found.` or, when the
working tree holds untracked files that a diff can never show, as a count plus
at most ten of those paths, for example `No tracked changes against HEAD.
3 untracked file(s) are not part of a diff summary: a.verse, b.verse, c.verse.`
That listing comes from a local `git ls-files --others --exclude-standard --`,
so untracked paths are never sent to a subagent and cost no model call. If the
listing itself fails, the clean-tree `No changes found.` answer is kept and the
failure is recorded in the result details only.

If the subagent cannot produce a summary, the tool returns its error instead;
the raw Git output is not included in the tool response. Retry the same tool
only for a transient local or model/transport failure, or after correcting the
reported Git error. Retrying does not mutate the repository: it reruns the
read-only Git command and, when applicable, an isolated subagent process.

For example, from a Pi session:

```txt
Summarize the changes since HEAD~3 with git_diff_summary.
```

That tool call takes `ref: "HEAD~3"`, so it summarizes `git diff HEAD~3`: every
change since that commit, including uncommitted changes to tracked files.

If this reports `unknown revision`, use an existing revision and call the tool
again. Do not use these delegated tools for write operations such as `git
commit` or `git push`; perform those directly in the parent session. A caller
that supplies an `AbortSignal` may cancel the subagent; a cancelled run is
reported as "Subagent run was cancelled." rather than an empty-summary error.
The child process is sent `SIGTERM` and, if it has not exited within five
seconds, force-killed with `SIGKILL`. The Git step itself is not retried
automatically.
