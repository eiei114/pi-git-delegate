/**
 * PR guard for the Pi OSS version-bump policy.
 *
 * `auto-release.yml` releases whatever version `package.json` declares after an authorized
 * dispatch, so a shipped change that never bumps the version silently misses the next release.
 * The guard therefore runs as its own `pull_request` step in `.github/workflows/ci.yml` and is
 * deliberately not part of `npm run ci`: a local `npm run ci` has no PR base ref to compare
 * against and must not need network access.
 *
 * Rules:
 * - shipped paths changed => the `package.json` version must increase
 * - a version bump requires a `CHANGELOG.md` update in the same diff
 * - both versions must be stable semver, matching the `auto-release.yml` pattern
 * - major bumps require explicit human approval
 * - CI, test and dev-tooling-only diffs (`.github/`, `scripts/`, `tests/`, `package-lock.json`,
 *   `ROADMAP.md`) need no bump, because none of them ships in the tarball
 *
 * Publishable paths: template defaults + `package.json` `files` + `pi.extensions` — exactly what
 * the published tarball contains. `README.md`, `docs/` and `CHANGELOG.md` ship, so a shipped
 * README/docs correction needs at least a patch bump like any other distributed change. A
 * `package.json` diff limited to non-shipped keys (`scripts`, `devDependencies`, ...) does not
 * change the published tarball and is not publishable on its own.
 *
 * Usage:
 *   BASE_REF=origin/main node scripts/check-version-bump.mjs
 *   ALLOW_MAJOR_VERSION_BUMP=1 BASE_REF=origin/main node scripts/check-version-bump.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

const SHIPPED_PATHS = [
  "extensions/",
  "lib/",
  "skills/",
  "prompts/",
  "themes/",
  "src/",
  "bin/",
];

/**
 * Top-level files the template ships even when a package forgets to list them in `files`.
 * They reach the npm page and the tarball, so editing them is a distributed change.
 */
const SHIPPED_FILES = [
  "README.md",
  "CHANGELOG.md",
  "SECURITY.md",
  "LICENSE",
];

/**
 * `package.json` keys whose values affect the published npm artifact. A diff that only touches
 * other keys (`scripts`, `devDependencies`, metadata) does not change what consumers receive.
 */
const SHIPPED_PKG_KEYS = [
  "name",
  "version",
  "type",
  "main",
  "module",
  "browser",
  "types",
  "typings",
  "bin",
  "exports",
  "files",
  "engines",
  "publishConfig",
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "bundleDependencies",
  "bundledDependencies",
  "pi",
];

// Same stable-semver pattern `auto-release.yml` enforces before it creates a tag.
const STABLE_SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const VALID_GIT_REF = /^[A-Za-z0-9._/-]+$/;

function fail(message) {
  console.error(`version:check fail — ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`version:check ok — ${message}`);
  process.exit(0);
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/**
 * Reads NUL-delimited (`git -z`) output without trimming or shell-style quoting.
 *
 * `git diff --name-only` quotes a path that holds non-ASCII bytes (`"docs/\\346..."`), and reports
 * a rename as only the destination path. Either shape hides a shipped path from `isPublishablePath`,
 * so the guard would approve a diff that really did change the tarball. `-z` returns raw paths (so
 * `docs/日本語.md` keeps its prefix), and `--no-renames` reports a move as an add plus a
 * delete, so a shipped file moved out of the `files` list still counts.
 */
function gitPaths(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((entry) => entry.length > 0);
}

function parseSemver(version, context) {
  const value = String(version ?? "").trim();
  if (!STABLE_SEMVER.test(value)) {
    fail(`${context} is not a stable semver: ${JSON.stringify(value)}`);
  }
  return value.split(".").map(Number);
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function hasMajorApproval() {
  if (process.env.ALLOW_MAJOR_VERSION_BUMP === "1") return true;
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !existsSync(eventPath)) return false;
  try {
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    const pr = event.pull_request ?? {};
    const haystack = `${pr.title ?? ""}\n${pr.body ?? ""}`.toLowerCase();
    return haystack.includes("major-approved");
  } catch {
    return false;
  }
}

function readHeadPackageJson() {
  return JSON.parse(readFileSync("package.json", "utf8"));
}

function readPackageVersionAt(ref) {
  const pkg = JSON.parse(runGit(["show", `${ref}:package.json`]));
  return pkg.version;
}

/**
 * Normalizes a `package.json` path entry to the shape `isPublishablePath` matches: directories
 * keep a trailing slash, files stay bare.
 */
function normalizePathEntry(entry) {
  const path = String(entry).replace(/^\.\//, "");
  if (path.endsWith("/") || !existsSync(path)) return path;
  return statSync(path).isDirectory() ? `${path}/` : path;
}

function loadPublishablePaths(headPackage) {
  const paths = new Set([...SHIPPED_PATHS, ...SHIPPED_FILES]);
  for (const entry of headPackage.files ?? []) {
    paths.add(normalizePathEntry(entry));
  }
  for (const extension of headPackage.pi?.extensions ?? []) {
    if (typeof extension === "string") paths.add(normalizePathEntry(extension));
  }
  if (existsSync("index.ts")) paths.add("index.ts");
  // `package.json` is handled by the shipped-key comparison below, not as an opaque path.
  return [...paths].filter((path) => path !== "package.json");
}

function isPublishablePath(file, publishable) {
  return publishable.some(
    (path) => file === path || (path.endsWith("/") && file.startsWith(path)),
  );
}

/**
 * Recursively sorts object keys so a reordered but otherwise unchanged manifest
 * does not look like a shipped-field change.
 */
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

/**
 * True when a shipped `package.json` field differs from the base ref. Fails safe (true) when
 * either side cannot be read, so the guard never silently approves an unreadable manifest.
 */
function shippedPackageFieldsChanged(baseRef, headPackage) {
  let basePackage;
  try {
    basePackage = JSON.parse(runGit(["show", `${baseRef}:package.json`]));
  } catch {
    return true;
  }
  return SHIPPED_PKG_KEYS.some(
    (key) =>
      JSON.stringify(canonicalize(basePackage[key])) !==
      JSON.stringify(canonicalize(headPackage[key])),
  );
}

const baseRef = process.env.BASE_REF ?? "origin/main";
if (
  typeof baseRef !== "string" ||
  baseRef.length === 0 ||
  baseRef.startsWith("-") ||
  baseRef.startsWith(".") ||
  baseRef.includes("..") ||
  baseRef.includes("//") ||
  baseRef.endsWith("/") ||
  baseRef.endsWith(".lock") ||
  !VALID_GIT_REF.test(baseRef)
) {
  fail(`BASE_REF is not a usable git ref: ${JSON.stringify(baseRef)}`);
}

let changed;
try {
  runGit(["rev-parse", "--verify", `${baseRef}^{commit}`]);
  changed = gitPaths(["diff", "--name-only", "--no-renames", "-z", `${baseRef}...HEAD`]);
} catch {
  console.log(
    "version:check skip — base ref not available (local run without the PR base fetched?)",
  );
  process.exit(0);
}

const headPackage = readHeadPackageJson();
const headVersionText = String(headPackage.version ?? "").trim();
const baseVersionText = String(readPackageVersionAt(baseRef) ?? "").trim();
const headVersion = parseSemver(headVersionText, "package.json version");
const baseVersion = parseSemver(
  baseVersionText,
  `${baseRef}:package.json version`,
);
const versionDelta = compareSemver(headVersion, baseVersion);

if (versionDelta < 0) {
  fail(
    `package.json version went backwards (${baseVersionText} -> ${headVersionText}).`,
  );
}

const publishable = loadPublishablePaths(headPackage);
const publishableChanged =
  changed.some((file) => isPublishablePath(file, publishable)) ||
  (changed.includes("package.json") &&
    shippedPackageFieldsChanged(baseRef, headPackage));

if (!publishableChanged) {
  ok(
    `no publishable runtime paths changed (${changed.length} file(s) in diff, ${headVersionText})`,
  );
}

if (versionDelta === 0) {
  fail(
    `publishable files changed but package.json version did not increase (${baseVersionText}). Bump patch/minor/major per the issue metadata.`,
  );
}

if (headVersion[0] > baseVersion[0] && !hasMajorApproval()) {
  fail(
    "major version bumps require explicit human approval. Add 'major-approved' to the PR title/body or rerun locally with ALLOW_MAJOR_VERSION_BUMP=1.",
  );
}

if (!changed.includes("CHANGELOG.md")) {
  fail("version bumped, but CHANGELOG.md was not updated in this PR.");
}

ok(
  `${baseVersionText} -> ${headVersionText}, CHANGELOG.md updated`,
);
