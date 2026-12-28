# Changelog

## [Unreleased]

### Fixed

- Report an unreadable settings file instead of silently dropping its model routes: the settings reader swallowed every read and parse failure, so an existing `.pi/settings.json` holding invalid JSON or a non-object top-level value made routing fall through to the agent-level settings file (or to no configuration at all) while `/git-delegate:status` printed its ordinary help and nothing anywhere named the file the user had just written. A new `loadGitDelegateConfigReport(cwd)` returns `{ config, warnings }` with one warning per settings file that exists but cannot be read as a JSON object, naming the absolute path and the parse error and never the settings contents. A missing file stays silent, `Invalid JSON in <path>: ...` and `<path> is not a JSON object.` stay distinct, and routing precedence is unchanged: the project file first, then the agent dir, which is only consulted when the project file yields no configuration. `loadGitDelegateConfig` keeps its signature and return value. `/git-delegate:status` prints each warning before the byte-identical help text, and the three summary tools record the warnings in `details.warnings` only, so their text output and prompt cost do not change and details without a warning keep today's exact shape. Nothing in the write path (`writeGitDelegateSettings`, the configure refusal) changed. `README.md` and `docs/examples.md` document the fallback.
- Report untracked files instead of a bare `No changes found.` when `git_diff_summary` meets a clean tracked tree: `git diff <ref>` never lists untracked files, so a working tree holding only new files answered "nothing changed" and the parent session dropped exactly the files a reviewer most wants to see. After an empty diff the tool now runs a read-only `git ls-files --others --exclude-standard --` and answers `No tracked changes against <ref>. <count> untracked file(s) are not part of a diff summary: <paths> (and <hidden> more).`, adding `untracked: { count, paths }` to the result details. At most ten paths are named and the count stays the real one, matching the context-hygiene framing of the 10 MiB output cap, and the listing never reaches a subagent, so the disclosure costs no model call. A clean tree with no untracked files still returns exactly `No changes found.` with unchanged details, a non-empty diff keeps the same `git diff` command, subagent call and details, and a failing `git ls-files` keeps the clean-tree answer with the failure recorded in `details.untrackedError` only rather than turning it into an error. `README.md` and `docs/examples.md` state the boundary.
- Refuse to overwrite a settings file `/git-delegate:configure` cannot parse: an existing `.pi/settings.json` (or agent settings file) holding invalid JSON or a non-object top-level value is now left byte-identical and the command warns `Cannot parse <path> as a JSON object. The file was left unchanged. Settings not saved.` instead of silently replacing models/providers/theme and every other key with only the `pi-git-delegate` block. Only an absent file starts from `{}`; a successful save still merges through `mergeGitDelegateSettings`, keeps unrelated keys and the pretty-printed trailing-newline output, and now writes through a temp file + rename so a failed write cannot truncate the existing settings. `/git-delegate:status` and the configure help keep working on an unreadable file.
- Report a `git_log_summary` range Git cannot resolve as an error carrying Git's stderr instead of the successful `No commits in range.` empty result, so a mistyped revision no longer reaches the parent agent as "no work happened". The empty mapping now covers only a repository that has no commits yet, probed with `git rev-parse --verify --quiet HEAD` because the tool always passes a revision and Git words an unborn HEAD as `bad revision 'HEAD'` (default path) or `ambiguous argument '<range>'` (explicit range) — the same text a wrong revision produces. The probe is decided by exit status and stderr, never by Git's wording, so a fatal Git error such as a malformed `.git/config` keeps its own message and a localized Git cannot turn a missing repository into an empty range. `unknown revision`, `bad revision`, `needed single revision` and `ambiguous argument` in a repository that does have commits now fall through to the normal failure path with Git's exit status, a valid range with no commits between its endpoints stays empty, a repository without commits yet still returns `No commits in range.` with `empty: true`, and a missing repository is still reported as Git's own error. `docs/examples.md` states the narrowed boundary.
- Force-kill an aborted subagent that ignores `SIGTERM`: the five-second escalation now checks the child's exit status (`exitCode`/`signalCode`) instead of `ChildProcess.killed`, which is always `true` after a successful `SIGTERM` send, so `SIGKILL` was never delivered and a cancelled run could leave the delegated `pi` process alive. The escalation timer is cleared when the child closes or errors, and the abort listener is removed from the caller's `AbortSignal` once the child closes.
- Report an unparseable subagent stdout stream ("Subagent stream was not JSON: ...") with a bounded, control-character-stripped excerpt of the first dropped line instead of the generic "Subagent returned no summary." error when the child exits 0 without any `message_end` event. Mixed streams that still produce a summary keep their current behaviour.
- Report a subagent run cancelled through an `AbortSignal` as an explicit cancellation ("Subagent run was cancelled.") instead of the generic "Subagent returned no summary." error.
- Report failed Git Delegate subagent runs as errors instead of returning their partial output as a summary.
- Preserve leading spaces in tracked filenames passed to `git_blame_summary`.
- Cancel `/git-delegate:configure` without saving when a provider or model prompt is dismissed. Submitting a blank field still selects the session default.

### Changed

- Add the Pi OSS version-bump guard: `scripts/check-version-bump.mjs` runs as `npm run version:check` in a `pull_request`-only `ci.yml` step (`fetch-depth: 0`, `BASE_REF: origin/<base ref>`), so a PR that changes shipped paths (runtime code, or the shipped README/docs) without raising the `package.json` version and updating `CHANGELOG.md` fails CI instead of silently missing the next authorized `auto-release.yml` dispatch. CI, test and dev-tooling-only diffs need no bump, nor does a `package.json` diff limited to non-shipped keys such as `scripts` or `devDependencies`. This PR ships a README line, so it carries its own patch bump. The guard stays out of `npm run ci` so local runs need no network access, and no release, tag, publish or publish-workflow behavior changed. Changed paths are collected with `git diff -z --no-renames`, so a shipped path holding non-ASCII bytes or a shipped file moved out of the tarball is still counted instead of passing the guard.
- Add the required npm-token publish guard: `scripts/check-no-npm-token.mjs` runs as `npm run publish:guard` inside `npm run ci`, so a workflow that references `NPM_TOKEN` / `NODE_AUTH_TOKEN` / `secrets.NPM_TOKEN`, or a `publish.yml` that drops `id-token: write`, fails CI instead of a release run. No publish workflow, trigger, permission block or secret changed.
- Correct the documented model-routing examples to model ids that the Pi catalog actually ships (`claude-haiku-4-5`), and explain how to check an id with `pi --list-models`. The previous `claude-3-5-haiku-latest` example produced a `Model "..." not found` warning at subagent start.
- Show the tool examples as chat requests with their equivalent tool arguments, matching how Pi actually invokes extension tools.
- State what the `git_diff_summary` and `git_blame_summary` examples actually cover: `git_diff_summary` with `ref` set to `HEAD~3` runs `git diff HEAD~3`, which also includes uncommitted tracked changes and is not a three-commit window, and blame summarizes the contributors of surviving lines rather than the file's most recent commit.
- Add `tests/docs-examples.test.mjs` to fail CI when a documented settings example uses a model id that is absent from the pinned Pi SDK catalog or a key the extension does not read.
- Fail CI when the `ROADMAP.md` test-file inventory stops matching `tests/*.test.mjs`, and correct the row to list all twelve files.
- Clarify how to invoke the git summary tools in Pi and document the `git_diff_summary` default.
- Pin Pi SDK devDependencies to `1.5.0`, align the extension's development TypeBox with the coding agent's `1.3.27` dependency, and verify the extension in an actual Pi host with the deterministic offline smoke harness.
- Share per-call provider/model parameter types across the three git summary tools.
- Move the Pi SDK devDependency pins from `1.5.2` to `1.6.0` and re-verify the extension against an actual Pi 1.6.0 host on Windows with the deterministic offline smoke harness, refreshing the committed evidence in `docs/verification/`.
- Update the `@types/node` devDependency lockfile resolution from `26.6.6` to `26.6.11` (manifest range `^26.1.0` unchanged), re-run `npm run ci` on that head, and sync the ROADMAP dependency/PR state with the merged Pi SDK and `typebox` updates.
- Move the Pi SDK devDependency pins from `1.6.0` to `1.7.0`, re-run `npm ci` and the whole `npm run ci` (`typecheck`, `node --test tests/*.test.mjs`, `publish:guard`, `smoke:pi`, `pack:check`) on this head on a Windows host, and refresh the committed `docs/verification/` evidence to that observation: all four `@earendil-works/pi-*` packages resolve to `1.7.0`, the working tree stays clean after `npm ci`, every test passes, and all five `pi-sdk-behavior-v2` smoke cases pass against the actual Pi 1.7.0 host. The ROADMAP dependency/PR state follows the same live observation.
- Move the Pi SDK devDependency pins from `1.7.0` to `1.10.0`, re-run `npm ci` and the whole `npm run ci` (`typecheck`, `node --test tests/*.test.mjs`, `publish:guard`, `smoke:pi`, `pack:check`) on this head on a Windows host, and refresh the committed `docs/verification/` evidence to that observation: all four `@earendil-works/pi-*` packages resolve to `1.10.0`, the working tree stays clean after `npm ci`, every test passes, and all five `pi-sdk-behavior-v2` smoke cases pass against the actual Pi 1.10.0 host. The Pi 1.10.0 host adds a `<model>` block to the agent system prompt, which the refreshed `happy_path` and `error_path` evidence records; no extension behaviour, tool text or settings key changed. The ROADMAP dependency/PR state follows the same live observation.
- Update the `typebox` devDependency from `1.4.8` to `1.4.10` and the `@types/node` lockfile resolution (Dependabot #119), released as `0.2.28`.

## [0.2.12] - 2026-10-12

### Changed

- Pin `@earendil-works/pi-*` devDependencies to `1.1.0` for SDK compatibility.
- Verify actual Pi host lifecycle and all three git-summary tools with a deterministic local provider.
- Require manual release dispatch so a routine version bump cannot release or publish on merge.

## [0.2.11] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.2.10] - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish





All notable changes to this project will be documented in this file.

This project follows semantic versioning.
## [0.2.5] - 2026-08-22

### Changed

- Merge the 2026-08-22 managed OSS dependency and maintenance PR batch.
## [0.2.4] - 2026-08-04

### Changed

- Bump package version for the Discord release webhook verification.
## [0.2.3] - 2026-07-21

### Changed

- Pin `@earendil-works/*` devDependencies to `^0.80.6` for reproducible CI.
- CI workflow aligns with the Pi extension template (`oven-sh/setup-bun@v2` before `npm ci`).
- Document `diffModel` / `logModel` / `blameModel` shorthand in configure help and `docs/examples.md`.

### Added

- `ROADMAP.md` — maintenance direction, current release status, and bounded (30–90 min) candidate maintenance seeds.
- Unit tests for `git-exec`, `prompts`, and `subagent-runner` helpers.
- Config smoke tests for `logModel` and `blameModel` shorthand routing.
- Integration test for empty `git_blame_summary` output.
- CI workflow smoke test verifying `npm run ci` runs on push/PR.
- `docs/incidents/2026-07-04-failed-npm-publish.md` — postmortem for a failed Trusted Publishing run.
## [0.2.2] - 2026-07-04

### Changed

- Add Buy Me a Coffee sponsor button to README and native GitHub funding link via `.github/FUNDING.yml`.
## [0.2.1] - 2026-06-27

### Changed

- README: add canonical `Quick start` section after `Install`, aligned with the Pi OSS extension template.
- README: preserve delegation guidance, configuration, and tool examples under `When to delegate`, `Configuration`, and `Tool examples`.
## [0.2.0] - 2026-06-13

### Added

- `git_diff_summary` typed tool — delegates `git diff` summarization to a subagent.
- `git_log_summary` typed tool — delegates `git log` digest generation to a subagent.
- `git_blame_summary` typed tool — delegates `git blame` contributor context to a subagent.
- `/git-delegate:configure` and `/git-delegate:status` commands for settings help.
- Removed template `skills/`, `prompts/`, and `themes/` resources to avoid Pi resource conflicts and invalid theme warnings.
## [0.1.2] - 2026-06-04

### Changed

- README and `docs/template-checklist.md` now follow the Pi OSS minimal-docs policy: `docs/` is optional, with explicit post-generation cleanup for template bootstrap docs.
- Template bootstrap docs (`github-template.md`, `repository-settings.md`, `typescript.md`) are labeled for delete-or-merge after setup.
## [0.1.1] - 2026-06-01

### Changed

- Publish workflow now supports npm publishing on merged package version bumps in addition to tags, releases, and manual dispatch.
- Publish workflow now installs a current npm CLI so npm Trusted Publishing OIDC is supported.
- CI and publish workflow commands no longer include literal trailing `\\n` text.
## [0.1.0] - YYYY-MM-DD

### Added

- Initial Pi package template.
- Example extension, Agent Skill, prompt, and theme.
- CI and npm Trusted Publishing workflow.
