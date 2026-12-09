# Pi Git Delegate

[![Join dotfield.xyz on Discord](https://img.shields.io/badge/Join%20dotfield.xyz%20on%20Discord-5865F2?logo=discord&logoColor=white)](https://discord.gg/4945dXZVW5)

[![CI](https://github.com/eiei114/pi-git-delegate/actions/workflows/ci.yml/badge.svg)](https://github.com/eiei114/pi-git-delegate/actions/workflows/ci.yml)
[![Publish](https://github.com/eiei114/pi-git-delegate/actions/workflows/publish.yml/badge.svg)](https://github.com/eiei114/pi-git-delegate/actions/workflows/publish.yml)
[![npm version](https://img.shields.io/npm/v/pi-git-delegate.svg)](https://www.npmjs.com/package/pi-git-delegate)
[![npm downloads](https://img.shields.io/npm/dm/pi-git-delegate.svg)](https://www.npmjs.com/package/pi-git-delegate)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Pi package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages)
[![Trusted Publishing](https://img.shields.io/badge/npm-Trusted%20Publishing-blue.svg)](docs/release.md)
<a href="https://buymeacoffee.com/ekawano114m"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" width="217" height="60"></a>

> Delegate git operations (diff/log/blame) to cheaper models via subagents — keeping parent context clean and cutting costs.

## What this is

Pi Git Delegate provides typed tools that internally delegate heavy git read operations (diff, log, blame) to subagents. The subagent processes the raw git output and returns only a concise summary to the parent session. This prevents large diffs from polluting the parent's context window and lets you route expensive operations to cheaper models.

## When to delegate

The cost leverage principle: **delegate only when input is large and output is small.**

| Operation | Delegation | Why |
|---|---|---|
| `git diff` (→ summary) | ✅ Delegate | Diff is large (1000+ tokens), summary is tiny |
| `git log` (→ changelog) | ✅ Delegate | Many commits → compact digest |
| `git blame` (→ context) | ✅ Delegate | Full blame is verbose; what matters is who/when/why |
| `git status` | ❌ Direct | Output is tiny; subagent overhead not worth it |
| `git push` / `git commit` | ❌ Direct | Write operations stay in parent for safety |

## Features

- **`git_diff_summary`** — delegate `git diff` to a subagent, return a 1-3 sentence summary
- **`git_log_summary`** — delegate `git log` range, return a structured digest
- **`git_blame_summary`** — delegate `git blame`, return who changed what and why
- **Per-tool model routing** — set `provider` and `model` per tool in `.pi/settings.json` (`null` uses the session defaults)
- **`/git-delegate:configure`** — interactive help for writing the settings block
- **`/git-delegate:status`** — show current model routing and example JSON
- **Model override parameter** — override model per-call via tool parameter
- **Failure recovery** — read [retry boundaries and failure behavior](docs/examples.md#failure-recovery-and-retry-boundaries)
- **Fallback to current model** — no config needed; uses the parent session model
- **Write guard** — no write operations exposed as tools

## Install

```bash
pi install npm:pi-git-delegate
```

Install locally (project-scoped):

```bash
pi install npm:pi-git-delegate -l
```

Try without installing:

```bash
pi -e .
```

## Quick start

After installing (see above) or running `pi -e .` from this repo, start Pi from the Git repository you want to inspect. Follow [Tool examples](#tool-examples) to ask Pi to use the tools.

The tools are registered automatically — no extra setup required.

## Configuration

Model routing is optional. Run in Pi:

```txt
/git-delegate:configure
```

This shows what each key does, prints a starter JSON block, and can save it to `.pi/settings.json` interactively.
Dismiss any provider or model prompt to cancel without saving. Submit a blank field to use the session provider or model for that field.
If the settings file already exists but cannot be parsed as a JSON object (invalid JSON, a merge conflict marker, a top-level value that is not an object), the save is refused with a warning and the file is left unchanged, so the rest of your Pi settings survive.

Check the current routing anytime with:

```txt
/git-delegate:status
```

An existing settings file that cannot be parsed as a JSON object (invalid JSON, a top-level value that is not an object, or a read failure) never reads as "no configuration": its routes are dropped, the agent-level settings file (`~/.pi/agent/settings.json`) is used instead, and `/git-delegate:status` prints one warning naming the absolute path and the parse error before the routing help. A missing settings file stays silent. The same warnings are recorded in each summary tool's `details.warnings`, so a tool's text output is unchanged.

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

`null` means "use the current session provider/model".

Use a model id that exists in your Pi catalog. `pi --list-models <pattern>`
prints the ids and the provider that owns them; the same pattern works for the
`diffModel` / `logModel` / `blameModel` shorthand. A wrong id is not rejected
when the settings load — Pi only warns and treats it as a custom model id when
the subagent runs.

## Tool examples

Install the package with `pi install npm:pi-git-delegate`, then start Pi from the Git repository you want to inspect. In Pi chat, ask:

```txt
Summarize my current working-tree changes using git_diff_summary with ref set to HEAD.
```

`git_diff_summary` uses `HEAD` by default and summarizes `git diff HEAD`. If there are no tracked changes and no untracked files, it returns `No changes found.` without starting a subagent; edit a tracked file first to see a summary. Untracked files are never part of a diff, so a clean tracked tree with new files answers `No tracked changes against HEAD. 3 untracked file(s) are not part of a diff summary: a.verse, b.verse, c.verse.` — at most ten paths are named, the message says how many were hidden, and the listing is produced locally by `git ls-files`, so untracked paths are never sent to a subagent and cost no model call. The other tools also inspect the current Git repository: give `git_log_summary` a commit range that exists there, or `git_blame_summary` a tracked file path. `pi list` only lists installed packages; ask Pi in chat to use a tool.

## Package contents

| Path | Purpose |
|---|---|
| `extensions/` | Pi TypeScript extension entrypoints |
| `lib/` | Shared TypeScript helpers |
| `docs/` | Optional supporting docs |

## Development

```bash
npm install
npm run ci
BASE_REF=origin/main npm run version:check  # PR-only semver/CHANGELOG guard, not part of npm run ci
```

## Release

This package is set up for npm Trusted Publishing, so no `NPM_TOKEN` is required.

```bash
npm version patch
git push
```

See [`docs/release.md`](docs/release.md) for setup details.

## Docs

`docs/` is optional supporting documentation, not a fixed six-file set. README stays the GitHub/npm entrypoint; add `docs/*.md` only when they help users or maintainers.

- [`docs/examples.md`](docs/examples.md) — tool usage examples
- [`docs/release.md`](docs/release.md) — Trusted Publishing details (README Release summarizes the flow)
- [`ROADMAP.md`](ROADMAP.md) — maintenance direction and bounded seed candidates

## Security

Pi packages can execute code with your local permissions. Review extensions before installing third-party packages.

For vulnerability reporting, see [`SECURITY.md`](SECURITY.md).

## Links

- npm: https://www.npmjs.com/package/pi-git-delegate
- GitHub: https://github.com/eiei114/pi-git-delegate
- Issues: https://github.com/eiei114/pi-git-delegate/issues

## License

MIT
