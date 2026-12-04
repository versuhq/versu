/**
 * Git operations module for version management.
 * Provides interfaces for commit analysis, tagging, and conventional commit parsing.
 * Supports monorepo and multi-module projects with module-specific tag management.
 */

import { type Commit, CommitParser } from "conventional-commits-parser";
import { logger } from "../utils/logger.js";
import { execa, ExecaError } from "execa";
import { type Module } from "../index.js";
import type { GitOptions, GitTag } from "./types.js";
import { isReleaseVersion, isValidVersionString } from "../semver/index.js";

/**
 * Shared CommitParser instance for parsing conventional commits.
 * Reused across all commit parsing operations to avoid repeated instantiation.
 */
const commitParser = new CommitParser({
  breakingHeaderPattern: /^(\w*)(?:\(([\w$@.\-*/ ]*)\))?!: (.*)$/,
});

/**
 * Retrieves all commits for a module since its last release tag.
 * Handles monorepo and single-repo scenarios with path filtering.
 * @param projectInfo - Module information including path and type
 * @param options - Git operation options
 * @param excludePaths - Paths to exclude using git pathspec syntax
 * @param fromRef - Optional Git reference to start analysis from (i.e. the cutoff point for commits to include)
 * @returns Promise resolving to array of parsed commits (oldest to newest)
 */
export async function getCommitsSinceLastTag(
  projectInfo: Module,
  tagVersionPrefix: string,
  stripModulePrefix: boolean,
  options: GitOptions = {},
  excludePaths: string[] = [],
  fromRef?: string,
): Promise<{ commits: Commit[]; lastTag: string | null }> {
  // Resolve the working directory, defaulting to current process directory
  const cwd = options.cwd || process.cwd();

  logger.debug("Getting commits for module since last tag", {
    moduleName: projectInfo.name,
    modulePath: projectInfo.path,
  });

  try {
    // Find the most recent tag for this module
    // For root modules, this finds general tags (v1.0.0)
    // For submodules, this finds module-specific tags (module@1.0.0)
    const lastTag = await getLastTagForModule(
      projectInfo,
      tagVersionPrefix,
      stripModulePrefix,
      fromRef,
      { cwd },
    );

    logger.debug("Last tag for module found", {
      moduleName: projectInfo.name,
      moduleType: projectInfo.type,
      lastTag,
    });

    // Build the git revision range
    // If tag exists: 'tag..HEAD' means commits after tag up to HEAD
    // If no tag: empty string means all commits in history (or from fromRef if provided)
    const range = lastTag
      ? `${lastTag}..HEAD`
      : fromRef
        ? `${fromRef}..HEAD`
        : "";
    const commits = await getCommitsInRange(
      range,
      projectInfo.path,
      { cwd },
      excludePaths,
    );
    return { commits, lastTag };
  } catch (_error) {
    // If tag lookup fails for any reason, fall back to all commits
    // This ensures we always have commit history for version determination
    const commits = await getCommitsInRange(
      fromRef ? `${fromRef}..HEAD` : "",
      projectInfo.path,
      { cwd },
      excludePaths,
    );
    return { commits, lastTag: null };
  }
}

const GIT_LOG_SPLIT_DELIMITER = "---COMMIT-END---";

/**
 * The trailer Versu adds to its release commits, one line per released
 * module (`Versu-Release: lib 1.1.0`). Commits carrying it, with a release
 * subject, are left out when collecting commits. They only record versions
 * Versu already released, so they're no change to release, and they'd
 * otherwise count as a `chore`.
 */
export const RELEASE_COMMIT_TRAILER = "Versu-Release";

/** How the subject of every Versu release commit starts. */
export const RELEASE_COMMIT_SUBJECT_PREFIX = "chore(release):";

const BREAKING_CHANGE_NOTE_TITLE = "BREAKING CHANGE";

const GIT_LOG_FORMAT = [
  "%s", // subject
  "%b", // body
  "-hash-", // delimiter for hash
  "%H", // full commit hash
  "-decorations-", // delimiter for decorations
  "%D", // ref names (tags, branches)
  "-authorName-", // delimiter for author name
  "%an", // author name
  "-authorEmail-", // delimiter for author email
  "%ae", // author email
  "-authorShortDate-", // delimiter for author short date
  "%as", // author short date (ISO 8601 format)
  "-committerName-", // delimiter for committer name
  "%cn", // committer name
  "-committerEmail-", // delimiter for committer email
  "%ce", // committer email
  "-committerShortDate-", // delimiter for commit short date
  "%cs", // commit short date (ISO 8601 format)
  "-versuRelease-", // delimiter for Versu's release commit trailer
  `%(trailers:key=${RELEASE_COMMIT_TRAILER},valueonly,separator=%x2C)`, // its values, comma-separated, empty on other commits
  GIT_LOG_SPLIT_DELIMITER, // delimiter for end of commit
];

/**
 * Retrieves commits within a specific git revision range with path filtering.
 * Uses git's native pathspec syntax for efficient filtering in monorepos.
 * @param range - Git revision range (e.g., 'tag1..tag2', 'tag..HEAD', or '' for all)
 * @param pathFilter - Optional path to filter commits (use '.' for root)
 * @param options - Git operation options
 * @param excludePaths - Paths to exclude using ':(exclude)path' syntax
 * @param strict - Throw when git fails, instead of logging a warning and
 * returning no commits, for callers that read "no commits" as "no changes"
 * @returns Promise resolving to array of parsed commits (oldest to newest)
 */
export async function getCommitsInRange(
  range: string,
  pathFilter?: string,
  options: GitOptions = {},
  excludePaths: string[] = [],
  strict = false,
): Promise<Commit[]> {
  // Resolve working directory, defaulting to current directory
  const cwd = options.cwd || process.cwd();

  logger.debug("Getting commits in range", { range, pathFilter, excludePaths });

  try {
    // Build git log command with custom format for easy parsing
    // Format: hash, subject, body, delimiter
    const args = ["log", `--format=${GIT_LOG_FORMAT.join("%n")}`];

    // Only add range if it's not empty
    // Empty range means "all commits" which is valid
    if (range.trim()) {
      args.push(range);
    }

    // Add pathspec separator ('--') if we have paths or excludes
    // This separates revision arguments from path arguments
    // Add path filter if provided and not root
    if (pathFilter && pathFilter !== ".") {
      args.push("--", pathFilter);
    } else if (await isRepositorySubdirectory({ cwd })) {
      // Without a path, git logs the whole repository, including the
      // directories next to the project's
      args.push("--", ".");
    } else if (excludePaths.length > 0) {
      // For root path, we still need to add the pathspec separator
      // when we have exclude patterns
      args.push("--");
    }

    // Add each exclude pattern using git's pathspec syntax
    // :(exclude)path tells git to ignore commits touching that path
    for (const excludePath of excludePaths) {
      if (excludePath && excludePath !== ".") {
        args.push(`:(exclude)${excludePath}`);
      }
    }

    logger.debug("Executing git command", { command: `git ${args.join(" ")}` });

    // Execute git log command
    // Silent mode prevents output pollution in GitHub Actions
    const { stdout } = await execa("git", args, { cwd });

    // Parse the formatted output into Commit objects, without Versu's own
    // release commits
    return parseGitLog(stdout).filter((commit) => !isReleaseCommit(commit));
  } catch (error) {
    if (strict) {
      throw new Error(`Failed to get git commits in range ${range}: ${error}`);
    }
    // Non-throwing error handling: log warning and return empty array
    // This allows the system to continue even if git operations fail
    logger.warning("Failed to get git commits", { error });
    return [];
  }
}

/**
 * Whether the directory is below the top of its repository, such as a project
 * in `api/` next to a frontend in `web/`.
 * @param options - Git operation options
 * @returns Promise resolving to `true` below the top, `false` at it
 * @internal
 */
async function isRepositorySubdirectory(
  options: GitOptions = {},
): Promise<boolean> {
  const { stdout } = await execa("git", ["rev-parse", "--show-prefix"], {
    cwd: options.cwd || process.cwd(),
  });
  return stdout.trim() !== "";
}

/**
 * Parses raw git log output into structured Commit objects with Conventional Commits analysis.
 * Resilient to parsing failures - classifies non-conventional commits as 'unknown' type.
 * @param output - Raw git log output using custom format
 * @returns Array of parsed Commit objects (empty if no valid commits)
 * @internal
 */
function parseGitLog(output: string): Commit[] {
  // Early return for empty output - no commits to parse
  if (!output.trim()) {
    return [];
  }

  logger.debug("Raw git log output", { output });

  const commits: Commit[] = [];

  // Split output into individual commit blocks using custom delimiter
  // Filter removes empty blocks (trailing delimiters, etc.)
  const commitBlocks = output
    .split(GIT_LOG_SPLIT_DELIMITER)
    .filter((block) => block.trim());

  for (const block of commitBlocks) {
    const parsed = commitParser.parse(block);

    if (!parsed.hash) {
      throw new Error("Parsed commit is missing hash");
    }

    logger.debug("Parsed commit", { hash: parsed.hash, commit: parsed });

    commits.push(parsed);
  }

  return commits;
}

/**
 * Whether a commit is one of Versu's release commits: it has the trailer and
 * a release subject. The trailer alone isn't enough. Squash-merging a branch
 * with a release commit copies that commit's message, trailer included, into
 * the squash commit, which carries real changes.
 */
function isReleaseCommit(commit: Commit): boolean {
  return (
    Boolean(commit.versuRelease?.trim()) &&
    Boolean(commit.header?.startsWith(RELEASE_COMMIT_SUBJECT_PREFIX))
  );
}

export function isBreakingCommit(commit: Commit): boolean {
  return (
    commit?.notes?.some((note) => note.title === BREAKING_CHANGE_NOTE_TITLE) ||
    false
  );
}

/**
 * Checks whether one commit is strictly before another in git history.
 * Returns true when `commitA` is an ancestor of `commitB` (and not the same commit).
 * @param commitA - Candidate older commit hash
 * @param commitB - Candidate newer commit hash
 * @param options - Git operation options
 * @returns Promise resolving to true if commitA is before commitB, otherwise false
 * @throws {Error} If git command fails for reasons other than "not an ancestor"
 */
export async function isCommitBefore(
  commitA: string,
  commitB: string,
  options: GitOptions = {},
): Promise<boolean> {
  const cwd = options.cwd || process.cwd();

  if (!commitA.trim() || !commitB.trim()) {
    throw new Error("Both commit hashes are required");
  }

  if (commitA === commitB) {
    return false;
  }

  try {
    await execa("git", ["merge-base", "--is-ancestor", commitA, commitB], {
      cwd,
    });
    return true;
  } catch (error) {
    if (error instanceof ExecaError && error.exitCode === 1) {
      return false;
    }

    throw new Error(
      `Failed to compare commits "${commitA}" and "${commitB}": ${error}`,
    );
  }
}

/**
 * Gets the most recent git tag for a module matching the specified regex pattern.
 *
 * The result hasTags indicates whether any tags matching the regex are found,
 * regardless of whether they are before or after the fromRef.
 *
 * The lastTag is the most recent tag that matches the regex and is before the
 * fromRef (if provided). If no matching tags exist, lastTag will be null.
 *
 * Tags of pre-release versions (`v1.2.0-rc.1`) are never the lastTag, so the
 * last stable release stays the baseline. Git's version sort puts
 * `v1.2.0-rc.1` after `v1.2.0`, and a pre-release's commits are released
 * again in the stable version that follows it. They still count for hasTags.
 *
 * @param tagRegex - Regular expression to match module tags, whose last
 * capture group is the version
 * @param fromRef - Optional Git reference to start analysis from (i.e. the cutoff point for commits to include)
 * @param options - Git operation options
 * @returns Object containing a boolean indicating if tags exist and the most recent tag name or null if no tags exist
 */
async function getLastTagMatchingRegex(
  tagRegex: RegExp,
  fromRef?: string,
  options: GitOptions = {},
): Promise<{ hasTags: boolean; lastTag: string | null }> {
  // Resolve working directory, defaulting to current directory
  const cwd = options.cwd || process.cwd();
  logger.debug("Executing git command", {
    command: `git tag -l --sort=-version:refname`,
  });

  const { stdout } = await execa(
    "git",
    ["tag", "-l", "--sort=-version:refname"],
    { cwd },
  );

  const trimmedStdout = stdout.trim();

  // Tags matching the module tag regex, pre-releases included
  const matchingTags = trimmedStdout
    .split("\n")
    .filter(Boolean)
    .flatMap((tag) => {
      const match = tagRegex.exec(tag);
      return match ? [{ tag, version: match.at(-1) }] : [];
    });

  // Pre-release tags still count as the module's own tags, so a module
  // released only as pre-releases doesn't fall back to another module's tag.
  const hasTags = matchingTags.length > 0;

  // Only stable tags can be the baseline. Return the first (most recent).
  const tags = matchingTags
    .filter(({ version }) => !isPrereleaseTagVersion(version))
    .map(({ tag }) => tag);

  if (!fromRef) {
    return { hasTags, lastTag: tags[0] || null };
  }

  for (const tag of tags) {
    const isBefore = await isCommitBefore(fromRef, tag, { cwd });
    if (isBefore) {
      return { hasTags, lastTag: tag };
    }
  }

  return { hasTags, lastTag: null };
}

/**
 * Whether a tag's version is a pre-release (`1.2.0-rc.1`). Versions that aren't
 * semver count as releases, so such tags are still found as before.
 */
function isPrereleaseTagVersion(version: string | undefined): boolean {
  return (
    version !== undefined &&
    isValidVersionString(version) &&
    !isReleaseVersion(version)
  );
}

/**
 * Finds the most recent git tag for a specific module with fallback to general tags.
 * Searches module-specific tags first (moduleName@*), then falls back to general tags.
 * @param projectInfo - Module information for tag pattern construction
 * @param options - Git operation options
 * @param fromRef - Optional Git reference to start analysis from (i.e. the cutoff point for commits to include)
 * @returns Most recent tag name or null if no tags exist
 */
export async function getLastTagForModule(
  projectInfo: Module,
  tagVersionPrefix: string,
  stripModulePrefix: boolean,
  fromRef?: string,
  options: GitOptions = {},
): Promise<string | null> {
  // Resolve working directory, defaulting to current directory
  const cwd = options.cwd || process.cwd();

  try {
    logger.debug("Finding last tag for module", {
      moduleName: projectInfo.name,
      moduleType: projectInfo.type,
    });

    const tagRegex = getModuleTagRegex(
      projectInfo.name,
      tagVersionPrefix,
      stripModulePrefix, // stripModulePrefix true for root modules
    );

    logger.debug("Looking for tags matching regex", { tagRegex });

    let result = await getLastTagMatchingRegex(tagRegex, fromRef, { cwd });

    if (result.hasTags) {
      return result.lastTag;
    }

    const escapedTagVersionPrefix = RegExp.escape(tagVersionPrefix);
    const regex = new RegExp(
      `^(.*)${escapedTagVersionPrefix}(\\d+\\.\\d+\\.\\d+.*)$`,
    );
    result = await getLastTagMatchingRegex(regex, fromRef, { cwd });

    return result.lastTag;
  } catch (error) {
    // Wrap error with context
    throw new Error(
      `Failed to get last tag for module ${projectInfo.name}: ${error}`,
    );
  }
}

/**
 * Finds the tag of a version, with or without build metadata: for
 * `core@1.1.0-rc.0`, that tag itself or one like `core@1.1.0-rc.0+abc1234`.
 * Tags carry the build metadata of the run that created them, which later
 * runs change, so the version alone identifies the tag.
 * @param versionTag - The tag name without build metadata (e.g., 'core@1.1.0-rc.0')
 * @param options - Git operation options
 * @returns Promise resolving to the most recently created matching tag, or null
 */
export async function findVersionTag(
  versionTag: string,
  options: GitOptions = {},
): Promise<string | null> {
  const cwd = options.cwd || process.cwd();
  // `git tag --list` takes glob patterns. Tag names can't contain glob
  // characters (`*`, `?`, `[`), so the tag name matches only itself.
  const { stdout } = await execa(
    "git",
    ["tag", "--list", "--sort=-creatordate", versionTag, `${versionTag}+*`],
    { cwd },
  );
  return (
    stdout
      .split("\n")
      .map((tag) => tag.trim())
      .find(Boolean) ?? null
  );
}

/**
 * Retrieves all git tags in the repository with parsed metadata.
 * Returns array with tag name, commit hash, and parsed module/version information.
 * @param options - Git operation options
 * @returns Promise resolving to array of GitTag objects (empty array if no tags exist)
 */
export async function getAllTags(
  tagVersionPrefix: string,
  options: GitOptions = {},
): Promise<GitTag[]> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // List all tags with custom format to get name and commit hash
    // %(refname:short): Tag name without refs/tags/ prefix
    // %(objectname): Full commit SHA that the tag points to

    logger.debug("Executing git command", {
      command: "git tag -l --format=%(refname:short) %(objectname)",
    });

    const { stdout } = await execa(
      "git",
      ["tag", "-l", "--format=%(refname:short) %(objectname)"],
      {
        cwd,
      },
    );

    // Parse each line into a GitTag object
    return stdout
      .trim()
      .split("\n")
      .filter((line: string) => line.trim()) // Remove empty lines
      .map((line: string) => {
        const [name, hash] = line.split(" ");
        if (name && hash) return { name, hash };
      })
      .filter((tag) => !!tag)
      .map((tag) => {
        // Parse tag name to extract module and version (if present)
        const { module, version } = parseTagName(tag.name, tagVersionPrefix);

        // Return structured tag object
        return {
          ...tag,
          module,
          version,
        };
      });
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to get all git tags: ${error}`);
  }
}

/**
 * Creates an annotated git tag at the current HEAD commit.
 * Annotated tags include tagger metadata, date, message, and can be GPG signed.
 * @param tagName - The tag name (e.g., 'core@1.0.0' or 'v1.0.0'). Must not already exist
 * @param message - The annotation message for the tag
 * @param options - Git operation options
 * @returns Promise that resolves when the tag is successfully created
 * @throws {Error} If tag creation fails (tag exists, invalid name, etc.)
 */
export async function createTag(
  tagName: string,
  message: string,
  options: GitOptions = {},
): Promise<void> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Create annotated tag with message
    // -a: Create an annotated tag (full git object)
    // -m: Provide tag message inline
    await execa("git", ["tag", "-a", tagName, "-m", message], { cwd });
  } catch (error) {
    // Wrap error with more context for debugging
    // Common failures: tag exists, no git repo, no user config
    throw new Error(`Failed to create tag ${tagName}: ${error}`);
  }
}

/**
 * Pushes a specific git tag to the configured remote repository.
 * @param tagName - The name of the tag to push
 * @param options - Git operation options
 * @returns Promise that resolves when the tag is successfully pushed
 * @throws {Error} If push fails (no remote, authentication, network, etc.)
 */
export async function pushTag(
  tagName: string,
  options: GitOptions = {},
): Promise<void> {
  const cwd = options.cwd || process.cwd();

  try {
    await execa("git", ["push", "origin", tagName], { cwd });
  } catch (error) {
    throw new Error(`Failed to push tag ${tagName}: ${error}`);
  }
}

/**
 * Pushes all local tags to the configured remote repository.
 * Only pushes tags that don't exist on remote. Does NOT push commits.
 * @param options - Git operation options
 * @returns Promise that resolves when all tags are successfully pushed
 * @throws {Error} If push fails (no remote, authentication, network, conflicts, etc.)
 */
export async function pushTags(options: GitOptions = {}): Promise<void> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Push all tags to the remote repository
    // --tags: Push all tags (annotated and lightweight)
    // This does NOT push commits, only tags
    await execa("git", ["push", "--tags"], { cwd });
  } catch (error) {
    // Wrap error with context
    // Common failures: no remote, auth, network, conflicts
    throw new Error(`Failed to push tags: ${error}`);
  }
}

/**
 * Generates a regular expression for matching module-specific git tags
 * and extracting version.
 *
 * Supports both prefixed (moduleName@v1.0.0) and non-prefixed (v1.0.0)
 * formats based on configuration.
 *
 * @param moduleName - The name of the module
 * @param tagVersionPrefix - The tag version prefix
 * @param stripModulePrefix - Whether to strip the module prefix
 * @returns A RegExp object for matching module-specific tags
 */
export function getModuleTagRegex(
  moduleName: string,
  tagVersionPrefix: string,
  stripModulePrefix: boolean,
): RegExp {
  const escapedTagVersionPrefix = RegExp.escape(tagVersionPrefix);

  const versionTagPattern = `${escapedTagVersionPrefix}(\\d+\\.\\d+\\.\\d+.*)`;

  if (stripModulePrefix) {
    return new RegExp(`^${versionTagPattern}$`);
  }

  const escapedModuleName = RegExp.escape(moduleName);

  return new RegExp(`^${escapedModuleName}@${versionTagPattern}$`);
}

export function getModuleTagName(
  moduleName: string,
  version: string,
  tagVersionPrefix: string,
  stripModulePrefix: boolean,
): string {
  // Construct tag name for a module, version and prefix
  if (stripModulePrefix) {
    return `${tagVersionPrefix}${version}`;
  }
  return `${moduleName}@${tagVersionPrefix}${version}`;
}

/**
 * Parses a git tag name to extract module and version components.
 *
 * This internal utility function handles multiple tag naming conventions used in
 * Versu and returns a structured object with extracted metadata. It supports:
 * - **Module tags**: `moduleName@version` (monorepo convention)
 * - **Version tags**: `v{version}` or `{version}` (single repo convention)
 * - **Custom tags**: Returns empty object for unrecognized formats
 *
 * @param tagName - The full git tag name to parse.
 *                  Can be any string, but structured formats are recognized.
 *
 * @param prefix - The expected version prefix (e.g., 'v') to identify version tags.
 *
 * @returns Object with optional `module` and `version` fields:
 *          - Both present: Module tag (e.g., `core@1.0.0`)
 *          - Only version: General tag (e.g., `v1.0.0`)
 *          - Empty object: Unrecognized format
 * @internal
 */
export function parseTagName(
  tagName: string,
  prefix: string,
): {
  module?: string;
  version?: string;
} {
  const escapedPrefix = RegExp.escape(prefix);
  const tagVersionPattern = `${escapedPrefix}(\\d+\\.\\d+\\.\\d+.*)`;

  // Try to match module-specific tag pattern: moduleName@<prefix>MAJOR.MINOR.PATCH...
  const match = tagName.match(new RegExp(`^(.+)@${tagVersionPattern}$`));

  if (match) {
    // Module tag matched - return both components
    return {
      module: match[1],
      version: match[2],
    };
  }

  // Try to match version-only tag pattern: <prefix>MAJOR.MINOR.PATCH...
  const versionMatch = tagName.match(new RegExp(`^${tagVersionPattern}$`));
  if (versionMatch) {
    // Version tag matched - return only version (no module)
    return {
      version: versionMatch[1],
    };
  }

  // Unrecognized format - return empty object
  return {};
}

/**
 * Checks if the git working directory is clean (no uncommitted changes).
 * Uses `git status --porcelain` to detect modified, staged, deleted, or untracked files.
 * @param options - Git operation options
 * @returns Promise resolving to true if clean, false if there are changes or on error
 */
export async function isWorkingDirectoryClean(
  options: GitOptions = {},
): Promise<boolean> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Get machine-readable status output
    // --porcelain: Stable, easy-to-parse format
    // `-- .`: only the directory, not the rest of the repository
    const { stdout } = await execa("git", ["status", "--porcelain", "--", "."], {
      cwd,
    });

    // Empty output means clean working directory
    // Any output indicates changes (modified, untracked, staged, etc.)
    return stdout.trim() === "";
  } catch (_error) {
    // On error, assume directory is not clean (safe default)
    // This could happen if not a git repo, or permissions issue
    return false;
  }
}

/**
 * Retrieves the name of the currently checked out git branch.
 *
 * This function returns the active branch name, which is useful for:
 * - Conditional logic based on branch (e.g., only release from 'main')
 * - CI/CD branch-specific workflows
 * - Logging and debugging
 * - Branch validation before operations
 *
 * Returns empty string if in detached HEAD state.
 * @param options - Git operation options
 * @returns Promise resolving to the current branch name (empty string if detached HEAD)
 * @throws {Error} If git command fails
 */
export async function getCurrentBranch(
  options: GitOptions = {},
): Promise<string> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Get the current branch name
    // --show-current: Returns active branch name or empty string if detached
    const { stdout } = await execa("git", ["branch", "--show-current"], {
      cwd,
    });

    // Return branch name (or empty string for detached HEAD)
    return stdout.trim();
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to get current branch: ${error}`);
  }
}

/**
 * Retrieves the abbreviated (short) SHA-1 hash of the current HEAD commit.
 *
 * This function returns a shortened version of the commit hash (typically 7 characters),
 * which is:
 * - Human-readable and easier to reference
 * - Suitable for build metadata in semantic versions
 * - Commonly used in CI/CD for build identification
 * - Still unique enough for most repositories
 *
 * The short SHA is git's default abbreviated format and balances uniqueness with brevity.
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to the abbreviated commit SHA.
 *          Typically 7 characters (e.g., 'abc1234').
 *          Length may vary based on repository size to ensure uniqueness.
 *
 * @throws {Error} If git command fails:
 *                 - Not in a git repository
 *                 - No commits exist (empty repository)
 *                 - Permissions issues
 */
export async function getCurrentCommitShortSha(
  options: GitOptions = {},
): Promise<string> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Get abbreviated commit SHA
    // rev-parse: Resolve git revision to commit hash
    // --short: Return abbreviated version (typically 7 chars)
    // HEAD: The current commit
    const { stdout } = await execa("git", ["rev-parse", "--short", "HEAD"], {
      cwd,
    });

    // Return the short SHA
    return stdout.trim();
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to get current commit SHA: ${error}`);
  }
}

/** Length of an abbreviated commit SHA, as git shows it by default. */
export const SHORT_SHA_LENGTH = 7;

/**
 * Abbreviates a full commit SHA for display (e.g. in messages and changelog
 * links), the way git shows it by default.
 * @param sha - A full commit SHA
 * @returns Its first {@link SHORT_SHA_LENGTH} characters
 */
export function getShortSha(sha: string): string {
  return sha.slice(0, SHORT_SHA_LENGTH);
}

/**
 * Retrieves the full SHA-1 of the current HEAD commit.
 * @param options - Git operation options
 * @returns Promise resolving to the full commit SHA
 * @throws {Error} If git command fails (not a repository, no commits, ...)
 */
export async function getCurrentCommitSha(
  options: GitOptions = {},
): Promise<string> {
  const cwd = options.cwd || process.cwd();

  try {
    const { stdout } = await execa("git", ["rev-parse", "HEAD"], { cwd });
    return stdout.trim();
  } catch (error) {
    throw new Error(`Failed to get current commit SHA: ${error}`);
  }
}

/**
 * Retrieves the absolute path of the repository's git directory
 * (usually `<repo>/.git`, or `<repo>/.git/worktrees/<name>` in a worktree).
 * @param options - Git operation options
 * @returns Promise resolving to the absolute git directory path
 * @throws {Error} If git command fails (e.g. not a git repository)
 */
export async function getGitDirectory(
  options: GitOptions = {},
): Promise<string> {
  const cwd = options.cwd || process.cwd();

  try {
    const { stdout } = await execa("git", ["rev-parse", "--absolute-git-dir"], {
      cwd,
    });
    return stdout.trim();
  } catch (error) {
    throw new Error(`Failed to get git directory: ${error}`);
  }
}

/**
 * Stages all changed files in the working directory for the next commit.
 *
 * This function executes git add with optional pathspec exclusions to stage files
 * while excluding specified paths. Supports glob expressions for pattern matching.
 *
 * Warning: Without exclusions, this stages everything in the working directory.
 * Use with caution in interactive environments.
 *
 * @param options - Git operation options, primarily for specifying working directory.
 * @param ignorePaths - Optional array of file paths or glob patterns to exclude from staging.
 *                      Paths should be relative to the repository root.
 *                      Supports glob expressions:
 *                      - *.log - All log files in root
 *                      - dist/** - All files under dist directory
 *                      - build/*.js - JavaScript files in build root
 *                      - src/*\/test - test directories anywhere under src
 *
 * @returns Promise that resolves when all files are successfully staged (excluding ignored paths).
 *
 * @throws {Error} If git add command fails
 */
export async function addChangedFiles(
  options: GitOptions = {},
  ignorePaths: string[] = [],
): Promise<void> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Build git add command with optional pathspec exclusions
    // Uses git's :(exclude)path syntax for efficient pattern exclusion
    const args = ["add", "--"];

    // Add root path
    args.push(".");

    // Add each exclusion pattern using git's pathspec syntax
    // :(exclude)path tells git to ignore files matching that path
    for (const ignorePath of ignorePaths) {
      if (ignorePath && ignorePath !== ".") {
        args.push(`:(exclude)${ignorePath}`);
      }
    }

    logger.debug("Executing git command", { command: `git ${args.join(" ")}` });

    // Stage all changes while respecting exclusion patterns
    await execa("git", args, { cwd });
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to add changed files: ${error}`);
  }
}

/**
 * Creates a git commit with the specified message using currently staged changes.
 * Files must be staged first (via `git add`). Follows Conventional Commits format.
 * @param message - The commit message (e.g., 'feat: description', 'fix: description')
 * @param options - Git operation options
 * @returns Promise that resolves when commit is created
 * @throws {Error} If commit fails (no staged changes, no git user, empty message, etc.)
 */
export async function commitChanges(
  message: string,
  options: GitOptions = {},
): Promise<void> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Create commit with staged changes
    // -m: Specify commit message inline
    await execa("git", ["commit", "-m", message], { cwd });
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to commit changes: ${error}`);
  }
}

/**
 * Pushes local commits to the remote repository.
 *
 * This function uploads all commits from the current branch that don't exist
 * on the remote. It uses `git push` without arguments, which:
 * - Pushes the current branch to its configured upstream
 * - Only pushes commits (use `pushTags()` for tags)
 * - Requires network access and authentication
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise that resolves when commits are successfully pushed.
 *
 * @throws {Error} If push fails:
 *                 - No remote configured
 *                 - No upstream branch set
 *                 - Authentication failure
 *                 - Network issues
 *                 - Remote rejects (e.g., force push needed, protected branch)
 */
export async function pushCommits(options: GitOptions = {}): Promise<void> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Push commits to remote
    // No arguments: Push current branch to configured upstream
    await execa("git", ["push"], { cwd });
  } catch (error) {
    // Wrap error with context
    throw new Error(`Failed to push commits: ${error}`);
  }
}

/**
 * Checks if there are any changes in the working directory or staging area.
 *
 * This function is similar to `isWorkingDirectoryClean()` but returns the opposite
 * boolean value. It's useful when you want to check if there's work to commit.
 *
 * Uses `git status --porcelain` to detect:
 * - Modified tracked files
 * - New untracked files
 * - Deleted files
 * - Staged changes
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to:
 *          - `true`: There are changes (modified, staged, untracked files)
 *          - `false`: Working directory is clean OR git command failed
 *
 * @throws {Error} If git status command fails.
 *                 Unlike `isWorkingDirectoryClean()`, this function throws on errors.
 */
export async function hasChangesToCommit(
  options: GitOptions = {},
): Promise<boolean> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Get machine-readable status output
    // --porcelain: Stable, easy-to-parse format
    // `-- .`: only the directory, which is all `addChangedFiles` stages
    const { stdout } = await execa("git", ["status", "--porcelain", "--", "."], {
      cwd,
    });

    // If output is not empty, there are changes
    // Returns true if changes exist, false if clean
    return stdout.trim().length > 0;
  } catch (error) {
    // Throw on error (unlike isWorkingDirectoryClean which returns false)
    throw new Error(`Failed to check git status: ${error}`);
  }
}

/**
 * Retrieves the URL of the current Git repository's 'origin' remote.
 *
 * This function executes a Git command to fetch the URL of the 'origin' remote
 * for the repository in the specified working directory.
 *
 * @param options - Configuration options for the Git operation
 * @param options.cwd - The working directory where the Git command should be executed.
 *                      Defaults to the current working directory if not specified.
 *
 * @returns A promise that resolves to the trimmed URL string of the 'origin' remote
 *
 * @throws {Error} If the Git command fails or the repository URL cannot be retrieved
 */
export async function getCurrentRepoUrl(
  options: GitOptions = {},
): Promise<string> {
  // Resolve working directory
  const cwd = options.cwd || process.cwd();

  try {
    // Get the URL of the 'origin' remote
    const { stdout } = await execa("git", ["remote", "get-url", "origin"], {
      cwd,
    });

    return stdout.trim();
  } catch (error) {
    throw new Error(`Failed to get repository URL: ${error}`);
  }
}

/**
 * Parses a git repository URL (SSH or HTTP/HTTPS) and extracts its components.
 *
 * Supports multiple URL formats:
 * - SSH: `git@github.com:owner/repo.git`
 * - HTTPS: `https://github.com/owner/repo.git`
 * - HTTP: `http://github.com/owner/repo.git`
 *
 * @param repoUrl - The repository URL to parse
 * @returns Object containing host, owner, and repo name
 * @throws {Error} If URL format is invalid or cannot be parsed
 * @internal
 */
export function parseRepoUrl(repoUrl: string): {
  host: string;
  owner: string;
  repo: string;
} {
  // Handle SSH format: git@github.com:owner/repo.git
  const sshMatch = repoUrl.match(/^(?:\w|-)+@([^:]+):(.+?)\/([^/]+?)(\.git)?$/);
  if (sshMatch) {
    return {
      host: sshMatch[1]!,
      owner: sshMatch[2]!,
      repo: sshMatch[3]!,
    };
  }

  // Handle HTTP/HTTPS format: https://github.com/owner/repo.git
  const httpsMatch = repoUrl.match(
    /^https?:\/\/([^/]+)\/(.+?)\/([^/]+?)(\.git)?$/,
  );
  if (httpsMatch) {
    return {
      host: httpsMatch[1]!,
      owner: httpsMatch[2]!,
      repo: httpsMatch[3]!,
    };
  }

  throw new Error(`Invalid repository URL format: ${repoUrl}`);
}

/**
 * Retrieves the current repository URL and converts it to HTTPS format.
 *
 * This function is useful for:
 * - Generating consistent HTTPS URLs for documentation
 * - Creating web links to the repository
 * - CI/CD systems that prefer HTTPS over SSH
 *
 * Converts SSH URLs (git@github.com:owner/repo.git) to HTTPS format
 * (https://github.com/owner/repo.git).
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to the repository URL in HTTPS format.
 *
 * @throws {Error} If:
 *                 - Unable to get remote URL
 *                 - URL format is invalid
 *                 - Not in a git repository
 */
export async function getRepoUrlAsHttps(
  options: GitOptions = {},
): Promise<string> {
  const repoUrl = await getCurrentRepoUrl(options);
  const { host, owner, repo } = parseRepoUrl(repoUrl);
  return `https://${host}/${owner}/${repo}.git`;
}

/**
 * Extracts the hostname from the current repository's remote URL.
 *
 * Returns the hosting service domain (e.g., 'github.com', 'gitlab.com',
 * 'bitbucket.org', or custom Git server hostname).
 *
 * Supports both SSH and HTTP/HTTPS URL formats.
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to the repository host (e.g., 'github.com').
 *
 * @throws {Error} If:
 *                 - Unable to get remote URL
 *                 - URL format is invalid
 *                 - Not in a git repository
 */
export async function getRepoHost(options: GitOptions = {}): Promise<string> {
  const repoUrl = await getCurrentRepoUrl(options);
  const { host } = parseRepoUrl(repoUrl);
  return host;
}

/**
 * Extracts the repository owner/organization name from the current repository's remote URL.
 *
 * Returns the account or organization that owns the repository.
 * For example:
 * - `git@github.com:microsoft/vscode.git` → 'microsoft'
 * - `https://github.com/facebook/react.git` → 'facebook'
 *
 * Supports both SSH and HTTP/HTTPS URL formats.
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to the repository owner name.
 *
 * @throws {Error} If:
 *                 - Unable to get remote URL
 *                 - URL format is invalid
 *                 - Not in a git repository
 */
export async function getRepoOwner(options: GitOptions = {}): Promise<string> {
  const repoUrl = await getCurrentRepoUrl(options);
  const { owner } = parseRepoUrl(repoUrl);
  return owner;
}

/**
 * Extracts the repository name from the current repository's remote URL.
 *
 * Returns the name of the repository without the owner prefix or .git suffix.
 * For example:
 * - `git@github.com:microsoft/vscode.git` → 'vscode'
 * - `https://github.com/facebook/react.git` → 'react'
 *
 * Supports both SSH and HTTP/HTTPS URL formats.
 *
 * @param options - Git operation options, primarily for specifying working directory.
 *
 * @returns Promise resolving to the repository name.
 *
 * @throws {Error} If:
 *                 - Unable to get remote URL
 *                 - URL format is invalid
 *                 - Not in a git repository
 */
export async function getRepoName(options: GitOptions = {}): Promise<string> {
  const repoUrl = await getCurrentRepoUrl(options);
  const { repo } = parseRepoUrl(repoUrl);
  return repo;
}

/**
 * Determines the Git provider name based on the repository host.
 * @param options - Configuration options for Git operations
 * @returns A promise that resolves to the provider name ('github', 'gitlab', 'bitbucket') or undefined if the host is not recognized
 * @example
 * const provider = await getProviderName({ cwd: '/path/to/repo' });
 * console.log(provider); // 'github'
 */
export async function getProviderName(
  options: GitOptions = {},
): Promise<WellKnownProvider | undefined> {
  const host = await getRepoHost(options);
  if (host.includes("github.com")) {
    return "github";
  } else if (host.includes("gitlab.com")) {
    return "gitlab";
  } else if (host.includes("bitbucket.org")) {
    return "bitbucket";
  }
}

export type WellKnownProvider = "github" | "gitlab" | "bitbucket";
