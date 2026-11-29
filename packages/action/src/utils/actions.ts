import * as core from "@actions/core";
import { join } from "path";

/** Base path where GitHub Actions are stored on the runner. @private */
const RUNNER_ACTIONS_PATH = "/home/runner/_work/_actions";

/**
 * Retrieves the GitHub Action repository identifier from environment variables.
 * @returns Action repository in 'owner/repo' format
 * @throws {Error} If GITHUB_ACTION_REPOSITORY environment variable is not set
 * @private
 */
function getGitHubActionRepository(): string {
  const repo = process.env.GITHUB_ACTION_REPOSITORY;
  if (!repo)
    throw new Error("GITHUB_ACTION_REPOSITORY environment variable is not set");
  return repo;
}

/**
 * Retrieves the GitHub Action ref from environment variables.
 * @returns Action ref (branch/tag/SHA), defaults to 'main' if not set
 * @private
 */
function getGitHubActionRef(): string {
  return process.env.GITHUB_ACTION_REF || "main";
}

/** Repository identifier for the currently executing GitHub Action. @private */
const GITHUB_ACTION_REPOSITORY = getGitHubActionRepository();

/** Git ref of the currently executing GitHub Action. @private */
const GITHUB_ACTION_REF = getGitHubActionRef();

/** Absolute path to the root directory of the currently executing GitHub Action. @private */
const ACTION_FILE_PATH = join(
  RUNNER_ACTIONS_PATH,
  GITHUB_ACTION_REPOSITORY,
  GITHUB_ACTION_REF,
);

/**
 * Constructs an absolute path to a file within the GitHub Action directory.
 * @param relativePath - Path relative to the action's root directory
 * @returns Absolute path to the file on the GitHub Actions runner
 */
export function getGitHubActionPath(relativePath: string): string {
  return join(ACTION_FILE_PATH, relativePath);
}

/**
 * Reads an optional boolean input: `true` only for "true" (case-insensitive).
 * An empty input means "not set", so the caller's (core's) default applies.
 * @param name - Input name as declared in action.yml
 * @returns The parsed value, or `undefined` when the input is empty
 */
export function parseBooleanInput(name: string): boolean | undefined {
  const value = core.getInput(name);
  return value === "" ? undefined : value.toLowerCase() === "true";
}

/**
 * Reads a boolean input with a default value.
 * @param name - Input name as declared in action.yml
 * @param defaultValue - Default value to use if the input is not set
 * @returns The parsed value, or the default if the input is empty
 */
export function parseBooleanInputWithDefault(name: string, defaultValue: boolean): boolean {
  return parseBooleanInput(name) ?? defaultValue;
}

/**
 * Reads an optional string input. An empty input means "not set", so the
 * caller's (core's) default applies.
 * @param name - Input name as declared in action.yml
 * @returns The value, or `undefined` when the input is empty
 */
export function parseStringInput(name: string): string | undefined {
  return core.getInput(name) || undefined;
}

/**
 * Reads a string input with a default value.
 * @param name - Input name as declared in action.yml
 * @param defaultValue - Default value to use if the input is not set
 * @returns The value, or the default if the input is empty
 */
export function parseStringInputWithDefault(name: string, defaultValue: string): string {
  return parseStringInput(name) ?? defaultValue;
}
