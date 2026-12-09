import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type GitDelegateToolName = "git_diff_summary" | "git_log_summary" | "git_blame_summary";
export type GitDelegateToolKey = "diff" | "log" | "blame";

export interface ModelRoute {
  provider: string | null;
  model: string | null;
}

export interface GitDelegateConfig {
  diff: ModelRoute;
  log: ModelRoute;
  blame: ModelRoute;
}

export interface ResolvedSubagentRoute {
  provider?: string;
  model?: string;
}

/**
 * The resolved routes plus one warning per settings file that exists but could
 * not be read as a JSON object. A missing file is not a warning: it is the
 * documented "no configuration" case.
 */
export interface GitDelegateConfigReport {
  config: GitDelegateConfig | undefined;
  warnings: string[];
}

export const NULL_MODEL_ROUTE: ModelRoute = {
  provider: null,
  model: null,
};

export const DEFAULT_GIT_DELEGATE_CONFIG: GitDelegateConfig = {
  diff: { ...NULL_MODEL_ROUTE },
  log: { ...NULL_MODEL_ROUTE },
  blame: { ...NULL_MODEL_ROUTE },
};

const TOOL_CONFIG_KEYS: Record<GitDelegateToolName, GitDelegateToolKey> = {
  git_diff_summary: "diff",
  git_log_summary: "log",
  git_blame_summary: "blame",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimOrUndefined(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function parseRoute(value: unknown): ModelRoute {
  if (!isRecord(value)) {
    return { ...NULL_MODEL_ROUTE };
  }

  return {
    provider: parseNullableString(value.provider),
    model: parseNullableString(value.model),
  };
}

function parseRouteWithShorthand(routeValue: unknown, shorthandModel: unknown): ModelRoute {
  const route = parseRoute(routeValue);
  // Explicit nested route object should always take precedence over shorthand.
  if (isRecord(routeValue)) {
    return route;
  }

  const model = parseNullableString(shorthandModel);
  if (model !== null) {
    return { provider: null, model };
  }

  return route;
}

/** Read outcome for one settings file: its parsed object, plus a warning when an existing file is unusable. */
interface SettingsFileRead {
  settings: Record<string, unknown> | undefined;
  warning: string | undefined;
}

const ROUTES_IGNORED = "Its pi-git-delegate model routes are ignored.";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reads one settings file for routing, keeping existence and readability apart.
 *
 * An absent file stays silent: "no settings file" is the documented default, so
 * a user without project settings must not gain new noise. An existing file that
 * cannot be read, cannot be parsed, or parses to a non-object always warns with
 * its absolute path, so routes the user believes they configured are never
 * dropped without a trace. The warning names the path and the failure only; the
 * settings contents never reach it.
 */
function readSettingsFile(filePath: string): SettingsFileRead {
  if (!existsSync(filePath)) return { settings: undefined, warning: undefined };

  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    return {
      settings: undefined,
      warning: `Cannot read ${filePath}: ${errorText(error)}. ${ROUTES_IGNORED}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      settings: undefined,
      warning: `Invalid JSON in ${filePath}: ${errorText(error)}. ${ROUTES_IGNORED}`,
    };
  }

  if (!isRecord(parsed)) {
    return { settings: undefined, warning: `${filePath} is not a JSON object. ${ROUTES_IGNORED}` };
  }

  return { settings: parsed, warning: undefined };
}

function parseGitDelegateConfig(settings: Record<string, unknown> | undefined): GitDelegateConfig | undefined {
  if (!settings) return undefined;
  const raw = settings["pi-git-delegate"];
  if (!isRecord(raw)) return undefined;

  return {
    diff: parseRouteWithShorthand(raw.diff, raw.diffModel),
    log: parseRouteWithShorthand(raw.log, raw.logModel),
    blame: parseRouteWithShorthand(raw.blame, raw.blameModel),
  };
}

/**
 * Loads the routes together with the warnings for every settings file that was
 * consulted but could not be read as a JSON object. Precedence is unchanged: the
 * project file first, then the agent dir, and the agent file is only consulted
 * when the project file yielded no configuration.
 */
export function loadGitDelegateConfigReport(cwd: string): GitDelegateConfigReport {
  const warnings: string[] = [];

  const project = readSettingsFile(resolve(cwd, ".pi", "settings.json"));
  if (project.warning) warnings.push(project.warning);
  const projectConfig = parseGitDelegateConfig(project.settings);
  if (projectConfig !== undefined) return { config: projectConfig, warnings };

  const agent = readSettingsFile(resolve(getAgentDir(), "settings.json"));
  if (agent.warning) warnings.push(agent.warning);
  return { config: parseGitDelegateConfig(agent.settings), warnings };
}

export function loadGitDelegateConfig(cwd: string): GitDelegateConfig | undefined {
  return loadGitDelegateConfigReport(cwd).config;
}

export function resolveSubagentRoute(
  toolName: GitDelegateToolName,
  config: GitDelegateConfig | undefined,
  override?: { provider?: string; model?: string },
): ResolvedSubagentRoute | undefined {
  const overrideProvider = trimOrUndefined(override?.provider);
  const overrideModel = trimOrUndefined(override?.model);
  if (overrideProvider || overrideModel) {
    return {
      provider: overrideProvider,
      model: overrideModel,
    };
  }

  if (!config) return undefined;

  const route = config[TOOL_CONFIG_KEYS[toolName]];
  const provider = trimOrUndefined(route.provider);
  const model = trimOrUndefined(route.model);
  if (!provider && !model) return undefined;

  return { provider, model };
}
