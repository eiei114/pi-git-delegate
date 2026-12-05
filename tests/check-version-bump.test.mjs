import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const checkerPath = fileURLToPath(new URL("../scripts/check-version-bump.mjs", import.meta.url));

function fixturePackageJson(version = "0.2.18") {
  return {
    name: "fixture",
    version,
    files: ["extensions/", "docs/", "README.md", "CHANGELOG.md"],
    pi: { extensions: ["./extensions"] },
    scripts: { ci: "node --test tests/*.test.mjs" },
    devDependencies: { typescript: "^7.0.2" },
  };
}

async function createFixtureRepo(t) {
  const cwd = await mkdtemp(join(tmpdir(), "check-version-bump-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
  const packageJson = fixturePackageJson();

  await mkdir(join(cwd, "extensions"), { recursive: true });
  await mkdir(join(cwd, ".github", "workflows"), { recursive: true });
  await writeFile(join(cwd, "package.json"), JSON.stringify(packageJson, null, 2));
  await writeFile(join(cwd, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
  await writeFile(join(cwd, "extensions", "index.ts"), "export {};\n");
  await writeFile(join(cwd, ".github", "workflows", "ci.yml"), "name: CI\n");
  git("init", "--quiet");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Version guard test");
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { cwd, git, packageJson };
}

function runVersionCheck(cwd, env = {}) {
  return spawnSync(process.execPath, [checkerPath], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, BASE_REF: "origin/main", GITHUB_EVENT_PATH: "", ...env },
  });
}

async function writePackageJson(cwd, packageJson) {
  await writeFile(join(cwd, "package.json"), JSON.stringify(packageJson, null, 2));
}

test("shipped runtime change without a version bump fails", async (t) => {
  const { cwd, git } = await createFixtureRepo(t);
  await writeFile(join(cwd, "extensions", "index.ts"), "export const shipped = true;\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "runtime change without a bump");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /publishable files changed but package\.json version did not increase/);
});

test("shipped runtime change with a bump and CHANGELOG entry passes", async (t) => {
  const { cwd, git, packageJson } = await createFixtureRepo(t);
  await writeFile(join(cwd, "extensions", "index.ts"), "export const shipped = true;\n");
  await writePackageJson(cwd, { ...packageJson, version: "0.2.19" });
  await writeFile(join(cwd, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- Shipped fix.\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "runtime change with a bump");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /0\.2\.18 -> 0\.2\.19, CHANGELOG\.md updated/);
});

test("CI, dev-script and package.json scripts changes need no bump", async (t) => {
  const { cwd, git, packageJson } = await createFixtureRepo(t);
  await writeFile(join(cwd, ".github", "workflows", "ci.yml"), "name: CI\n# guard step\n");
  await mkdir(join(cwd, "scripts"), { recursive: true });
  await writeFile(join(cwd, "scripts", "check-version-bump.mjs"), "export {};\n");
  await writePackageJson(cwd, {
    ...packageJson,
    scripts: { ...packageJson.scripts, "version:check": "node scripts/check-version-bump.mjs" },
  });
  git("add", "-A");
  git("commit", "--quiet", "-m", "ci guard only");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /no publishable runtime paths changed/);
});

test("a shipped README/docs change needs at least a patch bump", async (t) => {
  const { cwd, git } = await createFixtureRepo(t);
  await writeFile(join(cwd, "README.md"), "# Fixture\n\nDocumented a shipped behaviour change.\n");
  await mkdir(join(cwd, "docs"), { recursive: true });
  await writeFile(join(cwd, "docs", "examples.md"), "# Examples\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "shipped docs change without a bump");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /publishable files changed but package\.json version did not increase/);
});

test("a shipped path with non-ASCII bytes still needs a bump", async (t) => {
  const { cwd, git } = await createFixtureRepo(t);
  await mkdir(join(cwd, "docs"), { recursive: true });
  await writeFile(join(cwd, "docs", "日本語.md"), "# 例\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "non-ASCII shipped doc without a bump");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /publishable files changed but package\.json version did not increase/);
});

test("moving a shipped file out of the tarball still needs a bump", async (t) => {
  const { cwd, git } = await createFixtureRepo(t);
  await writeFile(join(cwd, "README.md"), "# Fixture\n\nShipped readme.\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "ship the readme");
  // The shipped README must exist in the base commit for the rename to be the change under test.
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  await mkdir(join(cwd, "tests"), { recursive: true });
  git("mv", "README.md", "tests/archived-readme.md");
  git("commit", "--quiet", "-m", "move the shipped readme out of the tarball");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /publishable files changed but package\.json version did not increase/);
});

test("a bump without a CHANGELOG entry fails", async (t) => {
  const { cwd, git, packageJson } = await createFixtureRepo(t);
  await writeFile(join(cwd, "extensions", "index.ts"), "export const shipped = true;\n");
  await writePackageJson(cwd, { ...packageJson, version: "0.2.19" });
  git("add", "-A");
  git("commit", "--quiet", "-m", "bump without changelog");

  const result = runVersionCheck(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /CHANGELOG\.md was not updated in this PR/);
});

test("an unstable or regressed package version fails", async (t) => {
  const prerelease = await createFixtureRepo(t);
  await writePackageJson(prerelease.cwd, { ...prerelease.packageJson, version: "0.2.19-beta.1" });
  prerelease.git("add", "-A");
  prerelease.git("commit", "--quiet", "-m", "prerelease version");

  const prereleaseResult = runVersionCheck(prerelease.cwd);
  assert.equal(prereleaseResult.status, 1, prereleaseResult.stdout);
  assert.match(prereleaseResult.stderr, /is not a stable semver/);

  const regressed = await createFixtureRepo(t);
  await writePackageJson(regressed.cwd, { ...regressed.packageJson, version: "0.2.17" });
  regressed.git("add", "-A");
  regressed.git("commit", "--quiet", "-m", "version regression");

  const regressedResult = runVersionCheck(regressed.cwd);
  assert.equal(regressedResult.status, 1, regressedResult.stdout);
  assert.match(regressedResult.stderr, /package\.json version went backwards/);
});

test("a major bump requires explicit approval", async (t) => {
  const { cwd, git, packageJson } = await createFixtureRepo(t);
  await writeFile(join(cwd, "extensions", "index.ts"), "export const shipped = true;\n");
  await writePackageJson(cwd, { ...packageJson, version: "1.0.0" });
  await writeFile(join(cwd, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- Major.\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "major bump");

  const blocked = runVersionCheck(cwd);
  assert.equal(blocked.status, 1, blocked.stdout);
  assert.match(blocked.stderr, /major version bumps require explicit human approval/);

  const approved = runVersionCheck(cwd, { ALLOW_MAJOR_VERSION_BUMP: "1" });
  assert.equal(approved.status, 0, approved.stderr || approved.stdout);
});

test("an unavailable base ref skips instead of failing a local run", async (t) => {
  const { cwd } = await createFixtureRepo(t);

  const result = runVersionCheck(cwd, { BASE_REF: "origin/not-fetched" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /version:check skip/);
});
