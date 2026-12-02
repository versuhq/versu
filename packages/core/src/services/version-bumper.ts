import { logger } from "../utils/logger.js";
import { getDependencyBumpType } from "../config/index.js";
import { ModuleRegistry } from "./module-registry.js";
import {
  bumpSemVer,
  formatSemVer,
  addBuildMetadata,
  generateTimestampPrereleaseId,
  maxBumpType,
  calculateBumpFromCommits,
} from "../semver/index.js";
import { AdapterMetadata } from "./adapter-identifier.js";
import { applySnapshotSuffix } from "../utils/versioning.js";
import { Module } from "../adapters/project-information.js";
import { getCurrentCommitSha, getShortSha } from "../git/index.js";
import type { ModuleCommitInfo } from "./commit-analyzer.js";
import type { VersuConfigWithDefaults } from "../config/types.js";
import type {
  PrereleaseBumpType,
  StableBumpType,
  Version,
} from "../semver/types.js";

/**
 * Configuration options for the version bumper service.
 */
export type VersionBumperOptions = {
  /** Whether to generate prerelease versions (e.g., 1.0.0-alpha.1). */
  prereleaseMode: boolean;
  /** Whether to bump versions of unchanged modules in prerelease mode. */
  bumpUnchanged: boolean;
  /** Whether to add build metadata (commit SHA) to versions. */
  addBuildMetadata: boolean;
  /** Whether to append -SNAPSHOT suffix for Gradle projects. */
  appendSnapshot: boolean;
  /** Adapter metadata providing project-specific capabilities. */
  adapter: AdapterMetadata;
  /** Whether to include timestamps in prerelease identifiers. */
  timestampVersions: boolean;
  /** Base prerelease identifier (e.g., 'alpha', 'beta', 'rc'). */
  prereleaseId: string;
  /** Absolute path to the repository root directory. */
  repoRoot: string;
  /** Project configuration including dependency bump rules. */
  config: VersuConfigWithDefaults;
};

/**
 * Internal representation of a module version change during processing.
 * Tracks mutable state as cascade effects are calculated.
 * @internal
 */
type ProcessingModuleChange = {
  /** The module being processed. */
  readonly module: Module;
  /** Original version before any changes. */
  readonly fromVersion: Version;
  /** Calculated new version string (initially empty, populated in final phase). */
  toVersion: string;
  /** Type of version bump to apply (can be upgraded during cascade processing). */
  bumpType: StableBumpType | PrereleaseBumpType | "none";
  /** Why this module's version is changing ('unchanged' indicates no processing needed). */
  reason: ChangeReason | "unchanged";
  /** Whether this module requires a version update. */
  needsProcessing: boolean;
};

/**
 * Final processed module version change result.
 * Represents a completed version calculation ready for application.
 */
export type ProcessedModuleChange = {
  /** The module with calculated version change. */
  readonly module: Module;
  /** Original semantic version before changes. */
  readonly fromVersion: Version;
  /** New calculated version string (e.g., '1.1.0', '1.1.0-alpha.1', '1.1.0-SNAPSHOT'). */
  readonly toVersion: string;
  /** Final bump type applied ('major', 'minor', 'patch', or 'none'). */
  readonly bumpType: StableBumpType | PrereleaseBumpType | "none";
  /** Reason for version change. */
  readonly reason: ChangeReason;
};

/**
 * Reason why a module's version is being changed.
 */
export type ChangeReason =
  | "commits" // Has Conventional Commits requiring a bump
  | "dependency" // Direct dependency changed
  | "cascade" // Transitive dependency changed
  | "prerelease-unchanged" // Included in prerelease despite no changes (bumpUnchanged enabled)
  | "gradle-snapshot"; // Gradle snapshot suffix appended

/**
 * Service for calculating version bumps across modules.
 * Handles commit analysis, dependency cascade effects, and various versioning strategies
 * (regular, prerelease, snapshot).
 */
export class VersionBumper {
  /**
   * Creates a new VersionBumper instance.
   * @param moduleRegistry - Registry containing all modules and their interdependencies
   * @param options - Configuration options controlling version bump behavior
   */
  constructor(
    private readonly moduleRegistry: ModuleRegistry,
    private readonly options: VersionBumperOptions,
  ) {}

  /**
   * Calculates version bumps for all modules based on their commits.
   * Orchestrates a three-phase process: initial bumps (commit analysis), cascade effects (dependency propagation),
   * and version application (applying strategies like prerelease, timestamps, build metadata).
   * @param moduleCommits - Map of module IDs to their commits since last version
   * @returns Promise resolving to array of processed module changes (only modules that need updates)
   * @throws {Error} If git operations fail
   */
  async calculateVersionBumps(
    moduleCommits: Map<string, ModuleCommitInfo>,
  ): Promise<ProcessedModuleChange[]> {
    logger.info("Calculating version bumps from commits");

    // Generate timestamp-based prerelease ID if timestamp versions are enabled
    let effectivePrereleaseId = this.options.prereleaseId;
    if (this.options.timestampVersions && this.options.prereleaseMode) {
      effectivePrereleaseId = generateTimestampPrereleaseId(
        this.options.prereleaseId,
      );
      logger.info("Generated timestamp prerelease ID", {
        prereleaseId: effectivePrereleaseId,
      });
    }

    // Step 1: Calculate initial bump types for all modules
    const processingModuleChanges = this.calculateInitialBumps(
      moduleCommits,
      effectivePrereleaseId,
    );

    // Step 2: Calculate cascade effects
    logger.info("Calculating cascade effects");
    const cascadedChanges = this.calculateCascadeEffects(
      processingModuleChanges,
    );

    // The commit this run builds from, the same for every changed module, so
    // each new version traces back to it (dependency changes included)
    const shortSha = this.options.addBuildMetadata
      ? getShortSha(await getCurrentCommitSha({ cwd: this.options.repoRoot }))
      : undefined;

    // Step 3: Apply version calculations and transformations
    logger.info("Calculating actual versions");
    const processedModuleChanges = this.applyVersionCalculations(
      cascadedChanges,
      effectivePrereleaseId,
      shortSha,
    );

    // Step 4: Dependencies first, so tags, changelogs and anything that
    // follows the release (GitHub releases, publishing) go in that order
    return this.orderByDependencies(processedModuleChanges);
  }

  /**
   * Calculates initial version bump types for all modules based on commits.
   *
   * This is Phase 1 of the version calculation process. It analyzes commits for each
   * module to determine the required version bump type using Conventional Commits
   * specification.
   *
   * The method creates a `ProcessingModuleChange` for **every** module in the registry,
   * not just those with commits. The `needsProcessing` flag determines which modules
   * will ultimately be updated.
   *
   * **Processing Decision Logic**:
   * - Module has commits requiring bump: `needsProcessing = true, reason = 'commits'`
   * - Prerelease mode with bumpUnchanged: `needsProcessing = true, reason = 'prerelease-unchanged'`
   * - Otherwise: `needsProcessing = false, reason = 'unchanged'`
   *
   * Build metadata alone doesn't make a module change: it's only added to
   * versions that change for one of the reasons above.
   *
   * A module whose current pre-release was tagged, with nothing to bump
   * since that tag, counts as unchanged (see {@link isUnchangedSinceVersionTag}).
   *
   * @param moduleCommits - Map of module IDs to their commits since last version.
   * @param effectivePrereleaseId - The pre-release identifier this run uses.
   *
   * @returns Array of processing module changes for all modules in the registry
   */
  private calculateInitialBumps(
    moduleCommits: Map<string, ModuleCommitInfo>,
    effectivePrereleaseId: string,
  ): ProcessingModuleChange[] {
    const processingModuleChanges: ProcessingModuleChange[] = [];

    // Iterate through ALL modules in the registry
    for (const [projectId, projectInfo] of this.moduleRegistry.getModules()) {
      const commitInfo = moduleCommits.get(projectId);
      const commits = commitInfo?.commits || [];

      // Determine bump type from commits only
      // Uses Conventional Commits spec to analyze commit types
      let bumpType = calculateBumpFromCommits(
        commits,
        this.options.config,
        this.options.prereleaseMode,
      );

      if (
        bumpType !== "none" &&
        this.isUnchangedSinceVersionTag(
          projectInfo,
          commitInfo,
          effectivePrereleaseId,
        )
      ) {
        logger.info("No changes since the module's tagged pre-release", {
          moduleId: projectId,
          version: projectInfo.version.raw,
        });
        bumpType = "none";
      }

      // Determine processing requirements and reason
      let reason: ChangeReason | "unchanged" = "unchanged";
      let needsProcessing = false;

      if (bumpType !== "none") {
        // Module has commits that require version changes
        needsProcessing = true;
        reason = "commits";
      } else if (this.options.prereleaseMode && this.options.bumpUnchanged) {
        // Prerelease mode with bumpUnchanged - include modules with no changes
        needsProcessing = true;
        reason = "prerelease-unchanged";
      }

      // Create module change for ALL modules - processing flag determines behavior
      processingModuleChanges.push({
        module: projectInfo,
        fromVersion: projectInfo.version,
        toVersion: "", // Will be calculated later
        bumpType: bumpType,
        reason: reason,
        needsProcessing: needsProcessing,
      });
    }

    return processingModuleChanges;
  }

  /**
   * Whether a pre-release run has nothing new for a module. Every pre-release
   * run sees all changes since the last stable release, so they alone always
   * call for a bump. When the module's current pre-release was tagged and no
   * commit since that tag calls for one, a new pre-release would only repeat
   * it. A run with another identifier (`beta` to `rc`) still bumps.
   */
  private isUnchangedSinceVersionTag(
    projectInfo: Module,
    commitInfo: ModuleCommitInfo | undefined,
    effectivePrereleaseId: string,
  ): boolean {
    if (
      !this.options.prereleaseMode ||
      commitInfo?.sinceVersionTag === undefined
    ) {
      return false;
    }

    // The identifier without the counter: `rc` for 1.1.0-rc.1
    const identifiers = [...projectInfo.version.prerelease];
    if (typeof identifiers.at(-1) === "number") {
      identifiers.pop();
    }
    if (identifiers.join(".") !== effectivePrereleaseId) {
      return false;
    }

    return (
      calculateBumpFromCommits(
        commitInfo.sinceVersionTag.commits,
        this.options.config,
        true,
      ) === "none"
    );
  }

  /**
   * Calculates cascade effects when modules change.
   *
   * This is Phase 2 of the version calculation process. It propagates version changes
   * through the module dependency graph, ensuring that when a module changes, all
   * modules that depend on it are also bumped appropriately.
   *
   * **Algorithm**: Uses a breadth-first traversal of the dependency graph:
   * 1. Start with all modules marked for processing (needsProcessing = true)
   * 2. For each module being processed, find all modules that depend on it
   * 3. Calculate required bump for dependents using dependency bump rules
   * 4. If dependent needs a higher bump, update it and add to processing queue
   * 5. Continue until no more cascades are needed
   *
   * **Complexity**: O(V + E) where V = number of modules, E = number of dependencies
   *
   * **In-Place Modification**: This method modifies the input array in place for
   * efficiency. The same array reference is returned with cascade effects applied.
   *
   * @param allModuleChanges - Array of all module changes (will be modified in place).
   *                          Should include all modules from calculateInitialBumps().
   *
   * @returns The same array with cascade effects applied
   */
  private calculateCascadeEffects(
    allModuleChanges: ProcessingModuleChange[],
  ): ProcessingModuleChange[] {
    const processed = new Set<string>();
    const moduleMap = new Map<string, ProcessingModuleChange>();

    // Create module map for O(1) lookups
    for (const change of allModuleChanges) {
      moduleMap.set(change.module.id, change);
    }

    // Start with ALL modules - treat them completely equally
    const queue = [...allModuleChanges];

    while (queue.length > 0) {
      const currentChange = queue.shift()!;

      // No processing needed, mark as processed
      if (!currentChange.needsProcessing || currentChange.bumpType === "none") {
        logger.debug("No processing needed, skipping module", {
          moduleId: currentChange.module.id,
        });
        processed.add(currentChange.module.id);
        continue;
      }

      // Skip if already processed
      if (processed.has(currentChange.module.id)) {
        logger.debug("Module already processed, skipping", {
          moduleId: currentChange.module.id,
        });
        continue;
      }

      // Mark as processed to avoid duplicate work
      processed.add(currentChange.module.id);
      const currentModuleInfo = this.moduleRegistry.getModule(
        currentChange.module.id,
      );

      // Iterate through all modules that depend on the current module
      for (const dependentName of currentModuleInfo.affectedModules) {
        logger.debug("Processing dependent module", {
          dependentName,
          affectedBy: currentChange.module.id,
          bumpType: currentChange.bumpType,
        });

        // Get the dependent module using O(1) lookup
        const existingChange = moduleMap.get(dependentName);
        if (!existingChange) {
          logger.debug("Dependent module not found in changes list", {
            dependentName,
          });
          continue; // Module not found in our module list
        }

        // Calculate the bump needed for the dependent
        // Uses configuration rules to determine how changes propagate
        const requiredBump = getDependencyBumpType(
          currentChange.bumpType,
          this.options.config,
          this.options.prereleaseMode,
        );

        if (requiredBump === "none") {
          logger.debug("Dependency change requires no cascade", {
            dependentName,
            affectedBy: currentChange.module.id,
          });
          continue; // No cascade needed
        }

        // Update the existing change with cascade information
        // Take the maximum bump type if multiple dependencies affect this module
        const mergedBump = maxBumpType([existingChange.bumpType, requiredBump]);
        if (mergedBump !== existingChange.bumpType) {
          logger.debug("Cascading bump for module", {
            dependentName,
            from: existingChange.bumpType,
            to: mergedBump,
            triggeredBy: currentChange.module.id,
          });
          // Update the module change in place
          existingChange.bumpType = mergedBump;
          existingChange.reason = "cascade";
          existingChange.needsProcessing = true;

          // Add to queue for further processing (transitive cascades)
          processed.delete(dependentName); // Allow re-processing
          queue.push(existingChange);
        } else {
          logger.debug("Module already at required bump level", {
            dependentName,
            bumpType: existingChange.bumpType,
          });
        }
      }
    }

    // Return the modified array (same reference, but with cascade effects applied)
    return allModuleChanges;
  }

  /**
   * Applies version calculations and transformations to all modules.
   *
   * This is Phase 3 (final) of the version calculation process. It takes modules
   * with calculated bump types and applies version transformations including:
   * - Semantic version bumping (major, minor, patch)
   * - Prerelease version generation
   * - Build metadata appending
   * - Snapshot suffix appending
   *
   * **Version Application Scenarios**:
   * 1. **Commits + Regular Mode**: Bump semantic version normally
   * 2. **Commits + Prerelease Mode**: Bump to prerelease version
   * 3. **No Commits + Prerelease + bumpUnchanged**: Force prerelease bump
   * 4. **Build Metadata Mode**: Append git SHA as metadata to versions changed by 1-3
   * 5. **Snapshot Mode**: Append -SNAPSHOT suffix
   *
   * @param processingModuleChanges - All module changes with calculated bump types
   *                                 from cascade effects phase.
   *
   * @param effectivePrereleaseId - Prerelease identifier to use (may include timestamp).
   *                               Example: 'alpha', 'alpha.20251021143022'
   *
   * @param shortSha - Short SHA of the commit the run builds from, for build
   *                   metadata. Example: 'a1b2c3d'
   *
   * @returns Array of processed module changes ready for application (only modules with needsProcessing = true)
   */
  private applyVersionCalculations(
    processingModuleChanges: ProcessingModuleChange[],
    effectivePrereleaseId: string,
    shortSha?: string,
  ): ProcessedModuleChange[] {
    const processedModuleChanges: ProcessedModuleChange[] = [];

    for (const change of processingModuleChanges) {
      let newVersion: Version = change.fromVersion;

      // Only apply version changes if module needs processing
      if (change.needsProcessing) {
        // Apply version bumps based on module state
        if (change.bumpType !== "none") {
          logger.debug("Bumping module version", {
            moduleId: change.module.id,
            from: change.fromVersion.version,
            bumpType: change.bumpType,
          });
          newVersion = bumpSemVer(
            change.fromVersion,
            change.bumpType,
            effectivePrereleaseId,
          );
        } else if (change.reason === "prerelease-unchanged") {
          // Scenario 3: No changes but force prerelease bump (bumpUnchanged enabled)
          // Keep semantic version, just add prerelease identifier
          newVersion = bumpSemVer(
            change.fromVersion,
            "prerelease",
            effectivePrereleaseId,
          );
        }
        // Add build metadata if enabled, to the version changed above
        // Build metadata doesn't affect version precedence per semver spec
        if (shortSha) {
          newVersion = addBuildMetadata(newVersion, shortSha);
        }
      }

      // Convert to string version
      change.toVersion = formatSemVer(newVersion);

      // Apply append snapshot suffix if enabled (to all modules in append mode)
      if (
        this.options.appendSnapshot &&
        this.options.adapter.capabilities.supportsSnapshots
      ) {
        const originalVersion = change.toVersion;
        change.toVersion = applySnapshotSuffix(change.toVersion);

        // If snapshot suffix was actually added and module wasn't already being processed, mark it for processing
        if (!change.needsProcessing && change.toVersion !== originalVersion) {
          change.needsProcessing = true;
          change.reason = "gradle-snapshot";
        }
      }

      // Add to update collection only if module needs processing
      if (change.needsProcessing) {
        // Convert to ProcessedModuleChange since we know needsProcessing is true
        const processedChange: ProcessedModuleChange = {
          module: change.module,
          fromVersion: change.fromVersion,
          toVersion: change.toVersion,
          bumpType: change.bumpType,
          reason: change.reason as ChangeReason, // Safe cast since needsProcessing is true
        };
        processedModuleChanges.push(processedChange);
      }
    }

    logger.info("Calculated versions for modules requiring updates", {
      moduleCount: processedModuleChanges.length,
    });
    return processedModuleChanges;
  }

  /**
   * Orders changes so that each module comes before the modules it affects
   * (directly or through other modules, changed or not), e.g. a library
   * before the applications that depend on it.
   *
   * The sort is stable: modules with no order between them keep their input
   * order, and so do modules that affect each other (a cycle).
   *
   * @param changes - The processed module changes to order
   * @returns A new array with the same changes, in dependency order
   */
  private orderByDependencies(
    changes: ProcessedModuleChange[],
  ): ProcessedModuleChange[] {
    const ids = new Set(changes.map((change) => change.module.id));

    // For each change, the other changed modules it affects, through any modules
    const affects = new Map<string, Set<string>>();
    for (const { module } of changes) {
      const affected = new Set<string>();
      for (const id of this.reachableFrom(module.id)) {
        if (ids.has(id) && id !== module.id) affected.add(id);
      }
      affects.set(module.id, affected);
    }

    // A module waits for the modules that affect it, unless they also wait for it
    const waitsFor = new Map<string, Set<string>>(
      changes.map((change) => [change.module.id, new Set<string>()]),
    );
    for (const [id, affected] of affects) {
      for (const other of affected) {
        const isCycle = affects.get(other)?.has(id) ?? false;
        if (!isCycle) {
          waitsFor.get(other)?.add(id);
        }
      }
    }

    const ordered: ProcessedModuleChange[] = [];
    const remaining = [...changes];
    while (remaining.length > 0) {
      // The first change, in input order, with nothing left to wait for
      const index = remaining.findIndex(
        (change) => waitsFor.get(change.module.id)?.size === 0,
      );
      const [next] = remaining.splice(index === -1 ? 0 : index, 1);
      if (!next) break;

      ordered.push(next);
      for (const waiting of waitsFor.values()) {
        waiting.delete(next.module.id);
      }
    }

    return ordered;
  }

  /** Every module reachable from `id` through `affectedModules`. */
  private reachableFrom(id: string): Set<string> {
    const modules = this.moduleRegistry.getModules();
    const reached = new Set<string>();
    const queue = [id];

    for (
      let current = queue.shift();
      current !== undefined;
      current = queue.shift()
    ) {
      for (const affected of modules.get(current)?.affectedModules ?? []) {
        if (!reached.has(affected)) {
          reached.add(affected);
          queue.push(affected);
        }
      }
    }

    return reached;
  }
}
