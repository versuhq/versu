import { logger } from "../utils/logger.js";
import {
  getCommitsInRange,
  getCommitsSinceLastTag,
  findVersionTag,
  getModuleTagName,
} from "../git/index.js";
import { ModuleRegistry } from "./module-registry.js";
import { Commit } from "conventional-commits-parser";
import { isChildPath } from "../utils/file.js";
import type { Module } from "../adapters/project-information.js";

/** A module's commits since its last release. */
export type ModuleCommitInfo = {
  /** Commits since the last stable tag (or since `fromRef`). */
  commits: Commit[];
  /** The last stable tag, the baseline for `commits`. */
  lastTag: string | null;
  /**
   * When the module's current version is a pre-release that was tagged, that
   * tag and the commits since it. They tell whether anything changed since
   * that pre-release, and what a new tagged pre-release lists in its notes,
   * while `commits` decides how much to bump.
   */
  sinceVersionTag?: { tag: string; commits: Commit[] };
};

/**
 * Analyzes git commits for each module, preventing double-counting in hierarchical structures.
 *
 * @remarks
 * Filters out child module commits from parent modules to ensure each commit is counted
 * only in the most specific module it affects.
 */
export class CommitAnalyzer {
  /**
   * Creates a new CommitAnalyzer.
   *
   * @param moduleRegistry - Registry with all discovered modules
   * @param repoRoot - Absolute path to repository root
   */
  constructor(
    private readonly moduleRegistry: ModuleRegistry,
    private readonly repoRoot: string,
  ) {}

  /**
   * Analyzes commits since the last release for all modules.
   *
   * @param fromRef - Optional Git reference to start analysis from
   * (i.e. the cutoff point for commits to include)
   * @param prereleaseMode - Whether the release makes pre-release versions.
   * Only then are the commits since a tagged pre-release looked up, as only
   * pre-release runs use them.
   * @returns Map of module ID to array of {@link Commit} objects
   * @throws {Error} If git operations fail
   */
  async analyzeCommitsSinceLastRelease(
    tagVersionPrefix: string,
    stripModulePrefix: boolean,
    fromRef?: string,
    prereleaseMode = false,
  ): Promise<Map<string, ModuleCommitInfo>> {
    logger.info("Analyzing commits since last release", { fromRef });

    const moduleCommits = new Map<string, ModuleCommitInfo>();

    // Iterate through all registered modules
    for (const [projectId, projectInfo] of this.moduleRegistry.getModules()) {
      // Find child module paths to exclude from this module's commits
      // This prevents double-counting commits in the module hierarchy
      const childModulePaths = this.findChildModulePaths(
        projectInfo.path,
        projectId,
      );

      // Retrieve commits for this module, excluding child modules
      const { commits, lastTag } = await getCommitsSinceLastTag(
        projectInfo,
        tagVersionPrefix,
        stripModulePrefix,
        { cwd: this.repoRoot },
        childModulePaths,
        fromRef,
      );

      const sinceVersionTag = prereleaseMode
        ? await this.getCommitsSinceVersionTag(
            projectInfo,
            tagVersionPrefix,
            stripModulePrefix,
            childModulePaths,
          )
        : undefined;

      // Store commits for this module
      moduleCommits.set(projectId, {
        commits,
        lastTag,
        ...(sinceVersionTag && { sinceVersionTag }),
      });

      // Log exclusions for debugging
      if (childModulePaths.length > 0) {
        logger.debug("Module excludes child modules", {
          moduleId: projectInfo.id,
          childCount: childModulePaths.length,
          childPaths: childModulePaths,
        });
      }
    }

    // Calculate and log summary statistics
    const totalCommits = Array.from(moduleCommits.values()).reduce(
      (sum, info) => sum + info.commits.length,
      0,
    );
    logger.info("Commit analysis completed", {
      totalCommits,
      moduleCount: moduleCommits.size,
    });

    return moduleCommits;
  }

  /**
   * The tag of the module's current version and the commits since it, when
   * that version is a pre-release and was tagged (e.g. `v1.1.0-rc.1` with
   * `tagPrereleases`), whatever its build metadata. `undefined` otherwise.
   */
  private async getCommitsSinceVersionTag(
    projectInfo: Module,
    tagVersionPrefix: string,
    stripModulePrefix: boolean,
    excludePaths: string[],
  ): Promise<ModuleCommitInfo["sinceVersionTag"]> {
    if (projectInfo.version.prerelease.length === 0) {
      return undefined;
    }

    // Without build metadata: the file may carry a newer run's SHA than the
    // tag (1.1.0-rc.0+def5678 in the file, v1.1.0-rc.0+abc1234 tagged)
    const versionTag = await findVersionTag(
      getModuleTagName(
        projectInfo.name,
        projectInfo.version.version,
        tagVersionPrefix,
        stripModulePrefix,
      ),
      { cwd: this.repoRoot },
    );
    if (!versionTag) {
      return undefined;
    }

    // Strict: on a git error, "no commits" would wrongly mean "no changes"
    // and skip a new pre-release
    const commits = await getCommitsInRange(
      `${versionTag}..HEAD`,
      projectInfo.path,
      { cwd: this.repoRoot },
      excludePaths,
      true,
    );
    return { tag: versionTag, commits };
  }

  /**
   * Finds all child module paths for exclusion during commit analysis.
   *
   * @param modulePath - Parent module path
   * @param moduleId - Parent module ID
   * @returns Array of child module paths
   */
  private findChildModulePaths(modulePath: string, moduleId: string): string[] {
    const childPaths: string[] = [];

    logger.debug("Finding child modules", { moduleId, modulePath });

    // Iterate through all modules to find children
    for (const [otherId, otherInfo] of this.moduleRegistry.getModules()) {
      // Skip the module itself
      if (otherId !== moduleId && isChildPath(otherInfo.path, modulePath)) {
        childPaths.push(otherInfo.path);
      }
    }

    logger.debug("Child modules found", {
      moduleId,
      childCount: childPaths.length,
      childPaths,
    });

    return childPaths;
  }
}
