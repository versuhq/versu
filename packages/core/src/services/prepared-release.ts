import * as path from "path";
import { Module, ProjectInformation } from "../adapters/project-information.js";
import {
  getCurrentCommitSha,
  getGitDirectory,
  getShortSha,
} from "../git/index.js";
import { formatSemVer, isSameVersion } from "../semver/index.js";
import { logger } from "../utils/logger.js";
import { ChangesRendererResult } from "./changes-renderer.js";
import { GitOperations } from "./git-operations.js";
import { ReleaseState, deleteReleaseState } from "./release-state.js";
import { logRunSummary } from "./run-summary.js";
import { ModuleChangeResult } from "./version-applier.js";
import {
  FinalizeOptions,
  ResolvedFinalizeOptions,
  resolveFinalizeOptions,
} from "./release-options.js";
import { ReleaseResult, preparedContentOf } from "./release-result.js";

/**
 * What finalizing needs from the preparer or resumer that created the
 * release, and nothing more.
 */
export type FinalizeContext = {
  readonly repoRoot: string;
  /**
   * Reads the current module versions through the adapter. A resumed
   * release (usually in a new process) loads configuration and plugins first.
   */
  readonly detectModules: (adapter: string) => Promise<ProjectInformation>;
};

type Status = "prepared" | "finalizing" | "finalized";

/**
 * A release that has been prepared (versions, changelogs and release notes
 * written) but not yet committed, pushed or tagged.
 *
 * Obtained only from `Versu.prepare()` or `Versu.resume()`, so a
 * release can never be finalized without having been prepared. Its single
 * transition is {@link finalize}:
 *
 * - success: the release becomes finalized; calling `finalize()` again throws.
 * - failure: the release stays prepared, so `finalize()` can be retried after
 *   fixing the problem.
 */
export class PreparedRelease {
  /** Whether any module version was updated. */
  readonly bumped: boolean;
  /** All modules discovered in the repository. */
  readonly discoveredModules: ReadonlyArray<Module>;
  /** Modules whose version changed. */
  readonly changedModules: ReadonlyArray<ModuleChangeResult>;
  /** Paths of the generated changelog files. */
  readonly changelogPaths: ReadonlyArray<ChangesRendererResult>;
  /** Paths of the generated release notes files. */
  readonly releaseNotesPaths: ReadonlyArray<ChangesRendererResult>;
  /** The full release state, as saved to the state file. */
  readonly state: ReleaseState;
  /**
   * Where the state was saved, or `null` when it was not saved
   * (dry-run, or a one-shot `Versu.release()`).
   */
  readonly stateFile: string | null;

  private status: Status = "prepared";
  private readonly context: FinalizeContext;

  /** @internal Created by `ReleasePreparer` or `ReleaseResumer`; not part of the public API. */
  constructor(
    state: ReleaseState,
    stateFile: string | null,
    context: FinalizeContext,
  ) {
    this.bumped = state.bumped;
    this.discoveredModules = state.discoveredModules;
    this.changedModules = state.changedModules;
    this.changelogPaths = state.changelogPaths;
    this.releaseNotesPaths = state.releaseNotesPaths;
    this.state = state;
    this.stateFile = stateFile;
    this.context = context;
  }

  /** `true` once {@link finalize} has completed successfully. */
  get finalized(): boolean {
    return this.status === "finalized";
  }

  /**
   * Verifies the working tree still matches this release, then commits
   * everything (including changes made since prepare), pushes, and creates
   * tags.
   *
   * @param options - Git behaviour. Naming (tag prefix, release notes file, …)
   *                  always comes from the prepared release.
   * @throws {Error} If the release was already finalized or is being
   *                 finalized, or if a check or git operation fails (in which
   *                 case the release stays prepared and can be retried).
   */
  async finalize(options: FinalizeOptions = {}): Promise<ReleaseResult> {
    if (this.status === "finalized") {
      throw new Error("This release was already finalized.");
    }

    if (this.status === "finalizing") {
      throw new Error("This release is already being finalized.");
    }

    const resolved = resolveFinalizeOptions(options, this.state.dryRun);
    
    if (this.state.dryRun && !resolved.dryRun) {
      throw new Error(
        "This release was prepared in dry-run mode, so no files were written. " +
          "Finalize it in dry-run mode too, or prepare it again without dry-run.",
      );
    }

    this.status = "finalizing";
    
    try {
      const result = await this.performFinalize(resolved);
      this.status = "finalized";
      logRunSummary(result);
      return result;
    } catch (error) {
      this.status = "prepared";
      throw error;
    }
  }

  private async performFinalize(
    options: ResolvedFinalizeOptions,
  ): Promise<ReleaseResult> {
    logger.info("Finalizing release", {
      stateFile: this.stateFile ?? "(in memory)",
      ...options,
    });

    const release = preparedContentOf(this.state);

    if (!this.state.bumped) {
      logger.info("Nothing was prepared for release; nothing to finalize");
      await this.discardStateFile(options.dryRun);
      return { ...release, createdTags: [] };
    }

    logger.startGroup("Verifying release state");

    await this.verifyHeadUnchanged();

    logger.endGroup();

    logger.startGroup("Verifying versions on disk");

    if (this.state.dryRun) {
      logger.info(
        "Release was prepared in dry-run mode, skipping on-disk version check",
      );
    } else {
      await this.verifyVersionsOnDisk();
    }

    logger.endGroup();

    logger.startGroup("Committing changes and pushing to remote");

    const createdTags = await this.commitPushAndTag(options);

    logger.endGroup();

    await this.discardStateFile(options.dryRun);

    logger.info("Semantic evolution completed successfully");

    const result = { ...release, createdTags };

    logger.debug("Execution result", { result });

    return result;
  }

  /** Commits made between the stages could change the computed versions. */
  private async verifyHeadUnchanged(): Promise<void> {
    const headSha = await getCurrentCommitSha({
      cwd: this.context.repoRoot,
    });

    if (headSha !== this.state.headSha) {
      throw new Error(
        `HEAD moved since prepare (was ${getShortSha(this.state.headSha)}, now ${getShortSha(headSha)}). ` +
          "Commits made between prepare and finalize can change the computed versions. " +
          "Discard the prepared changes and run prepare again.",
      );
    }
  }

  /**
   * Re-reads module versions through the adapter and fails if any module the
   * release changed no longer has the planned version, so tags never point at
   * files that disagree with them.
   */
  private async verifyVersionsOnDisk(): Promise<void> {
    const projectInformation = await this.context.detectModules(
      this.state.adapter,
    );

    const expected = this.state.changedModules.filter(
      (change) => change.declaredVersion,
    );

    const mismatches: Array<{ id: string; expected: string; actual: string }> =
      [];

    for (const change of expected) {
      const module = projectInformation.modules.get(change.id);
    
      if (!module) {
        mismatches.push({
          id: change.id,
          expected: change.to,
          actual: "(module not found)",
        });
      } else if (!isSameVersion(module.version, change.to)) {
        mismatches.push({
          id: change.id,
          expected: change.to,
          actual: formatSemVer(module.version),
        });
      }
    }

    if (mismatches.length > 0) {
      const details = mismatches
        .map((m) => `${m.id}: expected ${m.expected}, found ${m.actual}`)
        .join("; ");
      throw new Error(
        `Versions on disk no longer match the prepared release (${details}). ` +
          "A step between prepare and finalize changed them. Revert that change, " +
          "or discard the working tree changes and run prepare again.",
      );
    }

    logger.info("Versions on disk match the prepared release", {
      count: expected.length,
    });
  }

  /**
   * Git behaviour comes from the finalize options; the release notes file and
   * the tag names come from the state, so tags match the files prepare wrote.
   */
  private async commitPushAndTag(options: ResolvedFinalizeOptions) {
    const { settings } = this.state;
    
    const gitOperations = new GitOperations({
      repoRoot: this.context.repoRoot,
      dryRun: options.dryRun,
    });

    const changedModules = [...this.state.changedModules];

    await gitOperations.commitAndPushChanges(changedModules, {
      pushChanges: options.pushChanges,
      commitReleaseNotes: options.commitReleaseNotes,
      releaseNotesFilename: settings.releaseNotesFilename,
      excludePaths: await this.stateFileExcludePaths(),
    });

    // Tag names were fixed by prepare (stored on each change), so the tags
    // always match the changelog links.
    return gitOperations.createAndPushTags(changedModules, {
      createTags: options.createTags,
      pushChanges: options.pushChanges,
      sequentialTagPush: options.sequentialTagPush,
    });
  }

  /** Pathspecs that keep an in-tree state file out of the release commit. */
  private async stateFileExcludePaths(): Promise<string[]> {
    if (!this.stateFile) {
      return [];
    }

    const { repoRoot } = this.context;
    const relativePath = path.relative(repoRoot, this.stateFile);
    
    if (
      !relativePath ||
      relativePath.startsWith("..") ||
      path.isAbsolute(relativePath)
    ) {
      return [];
    }

    const gitDirectory = await getGitDirectory({ cwd: repoRoot });
    const relativeToGitDirectory = path.relative(gitDirectory, this.stateFile);
    
    if (
      !relativeToGitDirectory.startsWith("..") &&
      !path.isAbsolute(relativeToGitDirectory)
    ) {
      return [];
    }

    return [relativePath.split(path.sep).join("/")];
  }

  private async discardStateFile(dryRun: boolean): Promise<void> {
    if (!this.stateFile) {
      return;
    }

    if (dryRun) {
      logger.info("Dry run enabled, keeping release state", {
        path: this.stateFile,
      });
      return;
    }
    
    await deleteReleaseState(this.stateFile);
    
    logger.debug("Release state removed", { path: this.stateFile });
  }
}
