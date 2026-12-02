import { logger } from "../utils/logger.js";
import { MapModuleRegistry, type ModuleRegistry } from "./module-registry.js";
import { VersionManager } from "./version-manager.js";
import {
  getCurrentCommitSha,
  getProviderName,
  isWorkingDirectoryClean,
} from "../git/index.js";
import { CommitAnalyzer, type ModuleCommitInfo } from "./commit-analyzer.js";
import { VersionBumper, VersionBumperOptions } from "./version-bumper.js";
import {
  VersionApplier,
  VersionApplierOptions,
  ModuleChangeResult,
} from "./version-applier.js";
import { ChangesRenderer, ChangesRendererResult } from "./changes-renderer.js";
import { Module } from "../adapters/project-information.js";
import {
  RELEASE_STATE_SCHEMA_VERSION,
  ReleaseState,
  releaseSettingsFrom,
  resolveReleaseStatePath,
  writeReleaseState,
} from "./release-state.js";
import { FinalizeContext, PreparedRelease } from "./prepared-release.js";
import { LoadedProject, ProjectLoader } from "./project-loader.js";
import { logRunSummary } from "./run-summary.js";
import { ResolvedPrepareOptions } from "./release-options.js";
import { PreparedContent, preparedResultOf } from "./release-result.js";

type ModuleCommits = Map<string, ModuleCommitInfo>;

/**
 * Prepares a release: computes the new versions and writes version files,
 * changelogs and release notes, without any git operations, and hands the
 * result out as a {@link PreparedRelease}. Internal: `Versu` creates a fresh
 * preparer for each release.
 */
export class ReleasePreparer {
  // Set while writing the release.
  private moduleRegistry!: ModuleRegistry; // Set by discoverModulesAndAnalyzeCommits()

  /**
   * @param projectLoader - Loads the repository's configuration, plugins and
   *                        adapter; also says which repository this is.
   */
  constructor(private readonly projectLoader: ProjectLoader) {}

  /** Absolute repository root, as known to the project loader. */
  private get repoRoot(): string {
    return this.projectLoader.repoRoot;
  }

  /**
   * Computes the release and writes version files, changelogs and release
   * notes. Performs no git operations.
   *
   * @param persist - Save the state file (two-stage release). A one-shot
   *                  release passes `false` and finalizes from memory.
   */
  async prepare(
    options: ResolvedPrepareOptions,
    persist: boolean,
  ): Promise<PreparedRelease> {
    this.logPrepareStartup(options);

    const prepared = await this.doPrepare(options, persist);

    if (persist) {
      logRunSummary(preparedResultOf(prepared.state));
    }

    return prepared;
  }

  private logPrepareStartup(options: ResolvedPrepareOptions): void {
    logger.info("Preparing release", {
      repository: this.repoRoot,
      stateFile: options.stateFile || "(default)",
      adapter: options.adapter || "(auto-detect)",
      dryRun: options.dryRun,
      prereleaseMode: options.prereleaseMode,
      prereleaseId: options.prereleaseMode ? options.prereleaseId : undefined,
      bumpUnchanged: options.prereleaseMode ? options.bumpUnchanged : undefined,
      addBuildMetadata: options.addBuildMetadata,
      timestampVersions: options.timestampVersions,
      appendSnapshot: options.appendSnapshot,
      generateChangelog: options.generateChangelog,
      generateReleaseNotes: options.generateReleaseNotes,
      provider: options.provider || "(auto-detect)",
      changelogFilename: options.changelogFilename,
      releaseNotesFilename: options.releaseNotesFilename,
      fromRef: options.fromRef || "(no cutoff)",
      stripModulePrefix: options.stripModulePrefix,
      tagVersionPrefix: options.tagVersionPrefix,
      tagPrereleases: options.tagPrereleases,
    });
  }

  /**
   * Wraps the prepared state. Finalize's version check reuses the project
   * this preparer already loaded.
   */
  private createPreparedRelease(
    project: LoadedProject,
    state: ReleaseState,
    stateFile: string | null,
  ): PreparedRelease {
    const context: FinalizeContext = {
      repoRoot: this.repoRoot,
      detectModules: () => project.detector.detect(),
    };
    return new PreparedRelease(state, stateFile, context);
  }

  /**
   * Sets up what only changelog and release notes rendering needs: the
   * provider (for links).
   *
   * @returns The prepare options, with the provider filled in when detected.
   */
  private async setUpRendering(
    options: ResolvedPrepareOptions,
  ): Promise<ResolvedPrepareOptions> {
    const provider =
      options.provider || (await getProviderName({ cwd: this.repoRoot }));

    if (!provider) {
      logger.warning(
        "Could not detect provider, continuing without provider-specific features",
      );
    }

    logger.info("Provider set to", { provider });

    return { ...options, provider };
  }

  private async discoverModulesAndAnalyzeCommits(
    project: LoadedProject,
    options: ResolvedPrepareOptions,
  ): Promise<ModuleCommits> {
    this.moduleRegistry = new MapModuleRegistry(
      await project.detector.detect(),
    );

    logger.info("Module discovery completed", {
      modules: this.moduleRegistry.getModuleIds(),
    });

    // Analyze commits since last release
    const commitAnalyzer = new CommitAnalyzer(
      this.moduleRegistry,
      this.repoRoot,
    );

    return commitAnalyzer.analyzeCommitsSinceLastRelease(
      options.tagVersionPrefix,
      options.stripModulePrefix,
      options.fromRef,
      options.prereleaseMode,
    );
  }

  private async calculatingBumpsAndApplyingChanges(
    project: LoadedProject,
    options: ResolvedPrepareOptions,
    moduleCommits: ModuleCommits,
  ): Promise<{
    discoveredModules: Array<Module>;
    changedModules: ModuleChangeResult[];
  }> {
    const versionBumperOptions: VersionBumperOptions = {
      prereleaseMode: options.prereleaseMode,
      bumpUnchanged: options.bumpUnchanged,
      addBuildMetadata: options.addBuildMetadata,
      appendSnapshot: options.appendSnapshot,
      adapter: project.adapter,
      timestampVersions: options.timestampVersions,
      prereleaseId: options.prereleaseId,
      repoRoot: this.repoRoot,
      config: project.config,
    };

    const versionBumper = new VersionBumper(
      this.moduleRegistry,
      versionBumperOptions,
    );

    // Calculate version bumps with cascade effects
    const processedModuleChanges =
      await versionBumper.calculateVersionBumps(moduleCommits);

    const discoveredModules = Array.from(
      this.moduleRegistry.getModules().values(),
    );

    const versionUpdateStrategy =
      await project.moduleSystemFactory.createVersionUpdateStrategy(
        this.moduleRegistry,
      );

    const versionManager = new VersionManager(
      this.moduleRegistry,
      versionUpdateStrategy,
    );

    const versionApplierOptions: VersionApplierOptions = {
      dryRun: options.dryRun,
      tagVersionPrefix: options.tagVersionPrefix,
      stripModulePrefix: options.stripModulePrefix,
      tagPrereleases: options.tagPrereleases,
    };

    const versionApplier = new VersionApplier(
      versionManager,
      versionApplierOptions,
    );

    const changedModules = await versionApplier.applyVersionChanges(
      processedModuleChanges,
    );

    return { discoveredModules, changedModules };
  }

  private async generateChangelogs(
    project: LoadedProject,
    options: ResolvedPrepareOptions,
    changedModules: ModuleChangeResult[],
    moduleCommits: ModuleCommits,
    multiModule: boolean,
  ): Promise<ChangesRendererResult[]> {
    const changelogGenerator = new ChangesRenderer({
      render: options.generateChangelog,
      repoRoot: this.repoRoot,
      dryRun: options.dryRun,
      multiModule,
      filename: options.changelogFilename,
      tagVersionPrefix: options.tagVersionPrefix,
      stripModulePrefix: options.stripModulePrefix,
      config: project.config.changelog,
      provider: options.provider,
    });

    return changelogGenerator.render(changedModules, moduleCommits);
  }

  private async generateReleaseNotes(
    project: LoadedProject,
    options: ResolvedPrepareOptions,
    changedModules: ModuleChangeResult[],
    moduleCommits: ModuleCommits,
    multiModule: boolean,
  ): Promise<ChangesRendererResult[]> {
    const releaseNotesGenerator = new ChangesRenderer({
      render: options.generateReleaseNotes,
      repoRoot: this.repoRoot,
      dryRun: options.dryRun,
      multiModule,
      filename: options.releaseNotesFilename,
      tagVersionPrefix: options.tagVersionPrefix,
      stripModulePrefix: options.stripModulePrefix,
      config: project.config.release,
      provider: options.provider,
    });

    return releaseNotesGenerator.render(changedModules, moduleCommits);
  }

  private async assertCleanWorkingDirectory(dryRun: boolean): Promise<void> {
    if (!dryRun && !(await isWorkingDirectoryClean({ cwd: this.repoRoot }))) {
      throw new Error(
        "Working directory is not clean. Please commit or stash your changes.",
      );
    }
  }

  /**
   * Computes the release and writes version files, changelogs and release
   * notes (unless dry-run).
   */
  private async writeRelease(
    project: LoadedProject,
    options: ResolvedPrepareOptions,
  ): Promise<PreparedContent> {
    logger.startGroup("Discovering modules and analyzing commits");

    const moduleCommits = await this.discoverModulesAndAnalyzeCommits(
      project,
      options,
    );

    logger.endGroup();

    logger.startGroup("Calculating version bumps and applying changes");

    const { discoveredModules, changedModules } =
      await this.calculatingBumpsAndApplyingChanges(
        project,
        options,
        moduleCommits,
      );

    logger.endGroup();

    if (changedModules.length === 0) {
      return {
        bumped: false,
        discoveredModules,
        changedModules: [],
        changelogPaths: [],
        releaseNotesPaths: [],
      };
    }

    const multiModule = discoveredModules.length > 1;

    logger.startGroup("Generating changelogs");

    const changelogPaths = await this.generateChangelogs(
      project,
      options,
      changedModules,
      moduleCommits,
      multiModule,
    );

    logger.endGroup();

    logger.startGroup("Generating release notes");

    const releaseNotesPaths = await this.generateReleaseNotes(
      project,
      options,
      changedModules,
      moduleCommits,
      multiModule,
    );

    logger.endGroup();

    return {
      bumped: true,
      discoveredModules,
      changedModules,
      changelogPaths,
      releaseNotesPaths,
    };
  }

  /**
   * @param persist - Save the state file (two-stage release). A one-shot
   *                  release passes `false` and hands the state to finalize
   *                  in memory.
   */
  private async doPrepare(
    givenOptions: ResolvedPrepareOptions,
    persist: boolean,
  ): Promise<PreparedRelease> {
    const project = await this.projectLoader.load(givenOptions.adapter);

    assertSnapshotWithoutBuildMetadata(givenOptions, project);

    // From here on, `options` also carries the detected provider.
    const options = await this.setUpRendering(givenOptions);

    await this.assertCleanWorkingDirectory(options.dryRun);

    // Record HEAD before writing anything; finalize refuses to run if it moves.
    const headSha = await getCurrentCommitSha({ cwd: this.repoRoot });

    const release = await this.writeRelease(project, options);

    const state: ReleaseState = {
      schemaVersion: RELEASE_STATE_SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      headSha,
      adapter: project.adapter.id,
      dryRun: options.dryRun,
      settings: releaseSettingsFrom(options),
      ...release,
    };

    if (!persist) {
      return this.createPreparedRelease(project, state, null);
    }

    logger.startGroup("Saving release state");

    const statePath = await resolveReleaseStatePath(
      this.repoRoot,
      options.stateFile,
    );

    let stateFile: string | null = null;

    if (options.dryRun) {
      logger.info("Dry run enabled, skipping release state write", {
        path: statePath,
      });
    } else {
      // Always written, even when nothing was bumped, so finalize can
      // succeed as a no-op without workflow conditionals.
      await writeReleaseState(statePath, state);

      stateFile = statePath;

      logger.info("Release state saved", { path: statePath });
    }

    logger.endGroup();

    if (release.bumped) {
      logger.info(
        "Release prepared. Run any extra steps now, then finalize it to commit, push and tag",
      );
    }

    return this.createPreparedRelease(project, state, stateFile);
  }
}

/**
 * Rejects `appendSnapshot` together with `addBuildMetadata` when the adapter
 * supports snapshots. A snapshot is "the latest build of this version", which
 * Maven and Gradle already stamp per build when publishing. Build metadata
 * would make every commit its own snapshot line (`1.1.0+abc1234-SNAPSHOT`),
 * which no `1.1.0-SNAPSHOT` dependency picks up.
 */
function assertSnapshotWithoutBuildMetadata(
  options: ResolvedPrepareOptions,
  project: LoadedProject,
): void {
  if (
    options.appendSnapshot &&
    options.addBuildMetadata &&
    project.adapter.capabilities.supportsSnapshots
  ) {
    throw new Error(
      "append-snapshot and add-build-metadata can't be combined. Snapshot versions are already unique per build when published",
    );
  }
}
