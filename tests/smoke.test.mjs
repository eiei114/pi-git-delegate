import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const changelog = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const roadmap = await readFile(new URL("../ROADMAP.md", import.meta.url), "utf8");
const ciWorkflow = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const autoReleaseWorkflow = await readFile(new URL("../.github/workflows/auto-release.yml", import.meta.url), "utf8");
const publishWorkflow = await readFile(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");

test("package declares pi resources", () => {
  assert.deepEqual(packageJson.pi.extensions, ["./extensions"]);
  assert.equal(packageJson.pi.skills, undefined);
  assert.equal(packageJson.pi.prompts, undefined);
  assert.equal(packageJson.pi.themes, undefined);
});

test("package is discoverable as a Pi package", () => {
  assert.ok(packageJson.keywords.includes("pi-package"));
});

test("package uses public publish config", () => {
  assert.equal(packageJson.publishConfig.access, "public");
});

test("ci workflow runs tests on push and pull_request", () => {
  assert.match(ciWorkflow, /on:\s*[\s\S]*push:/);
  assert.match(ciWorkflow, /pull_request:/);
  assert.match(ciWorkflow, /os: \[ubuntu-latest, windows-latest\]/);
  assert.match(ciWorkflow, /npm run ci/);
  assert.match(packageJson.scripts.ci, /npm run smoke:pi/);
  assert.match(packageJson.scripts.ci, /npm run publish:guard/);
  assert.equal(packageJson.scripts["publish:guard"], "node scripts/check-no-npm-token.mjs");
});

test("ci workflow runs the version-bump guard on pull requests only", () => {
  assert.equal(packageJson.scripts["version:check"], "node scripts/check-version-bump.mjs");
  assert.doesNotMatch(
    packageJson.scripts.ci,
    /version:check/,
    "the guard needs the PR base ref, so it must stay out of npm run ci",
  );
  assert.match(ciWorkflow, /fetch-depth: 0/, "the guard needs history to resolve the base commit");
  assert.match(
    ciWorkflow,
    /- name: Verify version bump policy\r?\n\s*if: github\.event_name == 'pull_request'\r?\n\s*env:\r?\n\s*BASE_REF: origin\/\$\{\{ github\.base_ref \}\}\r?\n\s*run: npm run version:check/,
  );
});

test("roadmap distinguishes the latest release from the prepared package version", () => {
  const version = packageJson.version;
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const latestRelease = roadmap.match(/\| Latest release \| \*\*v([0-9]+\.[0-9]+\.[0-9]+)\*\*/)?.[1];
  assert.ok(latestRelease, "roadmap must identify the latest published release");
  assert.ok(roadmap.includes(`| \`package.json\` version | \`${version}\` (prepared for release; not yet published) |`));
  assert.doesNotMatch(changelog, new RegExp(`^## \\[${escapedVersion}\\]`, "m"));
  assert.notEqual(latestRelease, version, "SDK maintenance must not claim the unreleased bump was published");
});

test("roadmap keeps at least three active candidate seeds", () => {
  const candidateSection = roadmap.match(
    /^## Candidate maintenance seeds$([\s\S]*?)(?=^## |(?![\s\S]))/m,
  )?.[1];
  assert.ok(candidateSection, "Candidate maintenance seeds section missing from ROADMAP.md");

  const activeSeeds = candidateSection
    .split(/^### Seed /m)
    .slice(1)
    .filter((seed) => /^\d+\b[\s\S]*?^[ \t]*- \[ \]/m.test(seed));

  assert.ok(
    activeSeeds.length >= 3,
    `Candidate maintenance seeds must contain at least three active (- [ ]) seeds; found ${activeSeeds.length}`,
  );
});

test("roadmap test-file inventory matches the files node --test runs", async () => {
  const testFiles = (await readdir(new URL("../tests", import.meta.url)))
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => name.slice(0, -'.test.mjs'.length))
    .sort();
  const row = roadmap.match(/^\| Test files \| (\d+) \(([^)]*)\) \|$/m);
  assert.ok(row, "Test files row missing from ROADMAP.md");
  const declared = row[2]
    .split(",")
    .map((name) => name.trim().replaceAll("`", ""))
    .sort();
  assert.equal(Number(row[1]), testFiles.length, "Test files count must match tests/*.test.mjs");
  assert.deepEqual(declared, testFiles, "Test files row must list every tests/*.test.mjs entry");
});

test("roadmap open PRs row avoids stale hardcoded PR numbers", () => {
  const match = roadmap.match(/\| Open PRs \|([^|]+)\|/);
  assert.ok(match, "Open PRs row missing from ROADMAP.md");
  const cell = match[1].trim();
  assert.doesNotMatch(
    cell,
    /#\d+/,
    "Open PRs cell must not hardcode PR numbers that go stale after merge",
  );
});

test("changelog documents shipped releases and keeps prepared changes under Unreleased", () => {
  assert.match(changelog, /## \[0\.2\.2\] - 2026-07-04[\s\S]*?Buy Me a Coffee[\s\S]*?(?=## \[|$)/);
  const unreleasedBody = changelog.split("## [Unreleased]")[1]?.split(/^## \[/m)[0] ?? "";
  assert.match(
    unreleasedBody,
    /development TypeBox with the coding agent's `1\.3\.27` dependency.*actual Pi host.*deterministic offline smoke harness/i,
  );
});

test("template includes npm release workflow handoff", () => {
  assert.match(autoReleaseWorkflow, /actions:\s*write/);
  assert.match(autoReleaseWorkflow, /contents:\s*write/);
  assert.match(autoReleaseWorkflow, /gh workflow run publish\.yml/);
  const triggerPattern = /^on:\r?\n([\s\S]*?)^permissions:/m;
  const releaseTriggers = autoReleaseWorkflow.match(triggerPattern)?.[1];
  assert.equal(releaseTriggers?.trim(), "workflow_dispatch:");
  assert.equal(autoReleaseWorkflow.replace(/\r?\n/g, "\r\n").match(triggerPattern)?.[1]?.trim(), "workflow_dispatch:");
  assert.match(autoReleaseWorkflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.ok(autoReleaseWorkflow.includes("grep -Eq '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$'"));
  assert.match(publishWorkflow, /id-token:\s*write/);
  assert.match(publishWorkflow, /workflow_dispatch:/);
  assert.match(publishWorkflow, /npm publish --access public/);
  const publishTriggers = publishWorkflow.match(triggerPattern)?.[1] ?? "";
  assert.doesNotMatch(publishTriggers, /branches:\s*\n\s*- main|paths:/);
  const windowsPublishTriggers = publishWorkflow.replace(/\r?\n/g, "\r\n").match(triggerPattern)?.[1] ?? "";
  assert.match(windowsPublishTriggers, /workflow_dispatch:/);
  assert.doesNotMatch(windowsPublishTriggers, /branches:\s*\r?\n\s*- main|paths:/);
});
