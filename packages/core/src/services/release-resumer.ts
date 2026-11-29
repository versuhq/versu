import { ProjectInformation } from "../adapters/project-information.js";
import { logger } from "../utils/logger.js";
import { FinalizeContext, PreparedRelease } from "./prepared-release.js";
import { LoadedProject, ProjectLoader } from "./project-loader.js";
import {
  DEFAULT_PREPARE_OPTIONS,
  ResolvedResumeOptions,
} from "./release-options.js";
import {
  RELEASE_STATE_SCHEMA_VERSION,
  ReleaseState,
  readReleaseState,
  releaseSettingsFrom,
  resolveReleaseStatePath,
} from "./release-state.js";

/**
 * Picks up a release prepared earlier (usually in another process) from its
 * state file, and hands it out as a {@link PreparedRelease}. Internal: `Versu`
 * creates a fresh resumer for each resume.
 */
export class ReleaseResumer {
  /** Loaded only when finalize checks versions, with the state's adapter. */
  private project: LoadedProject | null = null;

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
   * Reads the release state saved by prepare.
   *
   * @throws {Error} If no release state exists (in dry-run mode, returns an
   *                 empty release whose `finalize()` does nothing instead).
   */
  async resume(options: ResolvedResumeOptions): Promise<PreparedRelease> {
    logger.info("Resuming release", {
      repository: this.repoRoot,
      stateFile: options.stateFile || "(default)",
      dryRun: options.dryRun,
    });

    // No summary: resuming only loads the state; finalize() reports the outcome.
    logger.startGroup("Loading release state");

    const statePath = await resolveReleaseStatePath(
      this.repoRoot,
      options.stateFile,
    );

    const state = await readReleaseState(statePath);

    logger.endGroup();

    if (!state) {
      if (options.dryRun) {
        logger.warning(
          "No release state found; nothing to finalize. A dry-run prepare does not save state",
          { path: statePath },
        );

        return this.createPreparedRelease(this.createEmptyState(), null);
      }

      throw new Error(
        `No release state found at ${statePath}. Run versu in prepare mode first.`,
      );
    }

    logger.info("Release state loaded", {
      path: statePath,
      preparedAt: state.createdAt,
      bumped: state.bumped,
      modules: state.changedModules.map((change) => ({
        id: change.id,
        from: change.from,
        to: change.to,
      })),
    });

    return this.createPreparedRelease(state, statePath);
  }

  private createPreparedRelease(
    state: ReleaseState,
    stateFile: string | null,
  ): PreparedRelease {
    const context: FinalizeContext = {
      repoRoot: this.repoRoot,
      detectModules: (adapter) => this.detectModules(adapter),
    };
    return new PreparedRelease(state, stateFile, context);
  }

  /**
   * Reads current module versions through the adapter, loading the project
   * on first use with the adapter prepare resolved.
   */
  private async detectModules(adapter: string): Promise<ProjectInformation> {
    this.project ??= await this.projectLoader.load(adapter);
    return this.project.detector.detect();
  }

  /**
   * A state with nothing to release, for a dry-run resume without state.
   * Nothing gets committed or tagged, so its settings are just the defaults.
   */
  private createEmptyState(): ReleaseState {
    return {
      schemaVersion: RELEASE_STATE_SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      headSha: "",
      adapter: "",
      dryRun: true,
      settings: releaseSettingsFrom(DEFAULT_PREPARE_OPTIONS),
      bumped: false,
      discoveredModules: [],
      changedModules: [],
      changelogPaths: [],
      releaseNotesPaths: [],
    };
  }
}
